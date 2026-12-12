import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.CODEX_BRIDGE_PORT || process.env.CODEX1_PORT || 47821);
const HOST = process.env.CODEX_BRIDGE_HOST || process.env.CODEX1_HOST || "127.0.0.1";
const WORKDIR = path.resolve(process.env.CODEX_BRIDGE_CWD || process.env.CODEX1_CWD || process.cwd());
const INSTANCE_NAME = process.env.CODEX_BRIDGE_NAME || process.env.CODEX1_NAME || "codex1";
const SUMMARY = process.env.CODEX_BRIDGE_SUMMARY || process.env.CODEX1_SUMMARY || "detailed";
const SANDBOX = process.env.CODEX_BRIDGE_SANDBOX || process.env.CODEX1_SANDBOX || "workspace-write";
const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
const CODEX_CONFIG_FILE = path.join(CODEX_HOME, "config.toml");
const CODEX_AUTH_FILE = path.join(CODEX_HOME, "auth.json");

function detectTopLevelConfigValue(key, fallback) {
  try {
    if (!fs.existsSync(CODEX_CONFIG_FILE)) return fallback;
    const text = fs.readFileSync(CODEX_CONFIG_FILE, "utf8");
    const re = new RegExp(`^${key}\\s*=\\s*["']([^"']+)["']`);
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      if (line.startsWith("[")) break;
      const m = line.match(re);
      if (m) return m[1];
    }
  } catch {
    // fallback
  }
  return fallback;
}

const MODEL = process.env.CODEX_BRIDGE_MODEL || process.env.CODEX1_MODEL || detectTopLevelConfigValue("model", "gpt-6.3-astra");
const EFFORT = process.env.CODEX_BRIDGE_EFFORT || process.env.CODEX1_EFFORT || "high";
const DATA_DIR = path.resolve(
  process.env.CODEX_BRIDGE_DATA_DIR || path.join(WORKDIR, ".codex-bridge", INSTANCE_NAME)
);
fs.mkdirSync(DATA_DIR, { recursive: true });

const STATE_FILE = path.join(DATA_DIR, "state.json");
const TURNS_FILE = path.join(DATA_DIR, "turns.json");
const EVENTS_FILE = path.join(DATA_DIR, "events.jsonl");
const HTML_FILE = path.join(__dirname, "index.html");

function detectActiveModelProvider() {
  return detectTopLevelConfigValue("model_provider", "openai");
}

function computeAuthConfigFingerprint() {
  const hash = crypto.createHash("sha256");
  hash.update("provider:" + detectActiveModelProvider() + "\n");
  for (const fp of [CODEX_CONFIG_FILE, CODEX_AUTH_FILE]) {
    try {
      if (fs.existsSync(fp)) {
        const content = fs.readFileSync(fp, "utf8");
        if (fp === CODEX_CONFIG_FILE) {
          // Only hash provider/model/auth-related lines so unrelated desktop/tui writes don't trigger restarts
          const relevant = content
            .split(/\r?\n/)
            .filter((l) => /^\s*(\[model_providers|model_provider\s*=|base_url\s*=|wire_api\s*=|experimental_bearer_token\s*=|requires_openai_auth\s*=)/.test(l))
            .join("\n");
          hash.update("cfg:" + relevant + "\n");
        } else {
          hash.update("auth:" + content + "\n");
        }
      }
    } catch {
      // ignore transient read errors during atomic write
    }
  }
  return hash.digest("hex");
}

const state = {
  instanceName: INSTANCE_NAME,
  model: MODEL,
  effort: EFFORT,
  modelProvider: detectActiveModelProvider(),
  summary: SUMMARY,
  sandbox: SANDBOX,
  cwd: WORKDIR,
  startedAt: new Date().toISOString(),
  status: "starting", // starting | ready | running | error | exited
  threadId: null,
  activeTurnId: null,
  childPid: null,
  cliVersion: null,
  availableModels: [],
  tokenUsage: null,
  lastError: null,
  turns: [], // [{ id, clientTurnKey, sender, prompt, sentAt, startedAt, completedAt, status, error, liveError, items: [...] }]
  rawEvents: [], // capped ring buffer of recent events for UI inspection
};

let lastAuthConfigFingerprint = computeAuthConfigFingerprint();
let pendingReloadReason = null;
let reloadInFlight = null;

const MAX_RAW_EVENTS = 600;
const sseClients = new Set();

function appendEventLog(entry) {
  try {
    fs.appendFileSync(EVENTS_FILE, JSON.stringify(entry) + "\n", "utf8");
  } catch (err) {
    console.error("[log error]", err.message);
  }
}

function saveThreadState() {
  try {
    fs.writeFileSync(
      STATE_FILE,
      JSON.stringify(
        {
          instanceName: state.instanceName,
          threadId: state.threadId,
          model: state.model,
          effort: state.effort,
          cwd: state.cwd,
          updatedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      "utf8"
    );
  } catch (err) {
    console.error("[state save error]", err.message);
  }
}

function loadSavedThreadId() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
      if (parsed && typeof parsed.threadId === "string" && parsed.threadId.length > 0) {
        return parsed.threadId;
      }
    }
  } catch {
    // ignore corrupt state file
  }
  return null;
}

function pushRawEvent(kind, payload) {
  const evt = {
    seq: Date.now() + "-" + Math.random().toString(36).slice(2, 7),
    ts: new Date().toISOString(),
    kind,
    payload,
  };
  state.rawEvents.push(evt);
  if (state.rawEvents.length > MAX_RAW_EVENTS) {
    state.rawEvents.splice(0, state.rawEvents.length - MAX_RAW_EVENTS);
  }
  appendEventLog(evt);
  broadcast("raw", evt);
}

function loadSavedTurns() {
  try {
    if (fs.existsSync(TURNS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(TURNS_FILE, "utf8"));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore
  }
  return [];
}

let saveTurnsTimer = null;
function scheduleSaveTurns() {
  if (saveTurnsTimer) return;
  saveTurnsTimer = setTimeout(() => {
    saveTurnsTimer = null;
    try {
      fs.writeFileSync(TURNS_FILE, JSON.stringify(state.turns, null, 2), "utf8");
    } catch (err) {
      console.error("[turns save error]", err.message);
    }
  }, 300);
}

state.turns = loadSavedTurns();

function broadcast(eventName, data) {
  if (eventName === "turn_updated" || eventName === "item_updated" || eventName === "item_delta") {
    scheduleSaveTurns();
  }
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(frame);
    } catch {
      sseClients.delete(res);
    }
  }
}

function getSummarySnapshot() {
  return {
    instanceName: state.instanceName,
    model: state.model,
    effort: state.effort,
    modelProvider: state.modelProvider,
    summary: state.summary,
    sandbox: state.sandbox,
    cwd: state.cwd,
    startedAt: state.startedAt,
    status: state.status,
    threadId: state.threadId,
    activeTurnId: state.activeTurnId,
    childPid: state.childPid,
    cliVersion: state.cliVersion,
    tokenUsage: state.tokenUsage,
    lastError: state.lastError,
    turns: state.turns,
    rawEvents: state.rawEvents.slice(-150),
  };
}

function broadcastStatus() {
  broadcast("status", {
    status: state.status,
    threadId: state.threadId,
    activeTurnId: state.activeTurnId,
    childPid: state.childPid,
    cliVersion: state.cliVersion,
    tokenUsage: state.tokenUsage,
    lastError: state.lastError,
    model: state.model,
    effort: state.effort,
    modelProvider: state.modelProvider,
  });
}

function findOrCreateTurn(turnId) {
  let turn = state.turns.find((t) => t.id === turnId);
  if (!turn) {
    // Attach to the most recent pending turn without an assigned turnId
    turn = [...state.turns].reverse().find((t) => !t.id && t.status === "sending");
    if (turn) {
      turn.id = turnId;
    } else {
      turn = {
        id: turnId,
        sender: "codex",
        prompt: null,
        sentAt: new Date().toISOString(),
        startedAt: new Date().toISOString(),
        completedAt: null,
        status: "running",
        error: null,
        items: [],
      };
      state.turns.push(turn);
    }
  }
  return turn;
}

function upsertItem(turn, itemObj, startedAtMs, completedAtMs, isCompleted) {
  if (!itemObj || !itemObj.id) return null;
  let existing = turn.items.find((it) => it.id === itemObj.id);
  if (!existing) {
    existing = {
      id: itemObj.id,
      type: itemObj.type,
      status: isCompleted ? "completed" : "in_progress",
      startedAt: startedAtMs ? new Date(startedAtMs).toISOString() : new Date().toISOString(),
      completedAt: completedAtMs ? new Date(completedAtMs).toISOString() : null,
      text: "",
      reasoningSummary: [],
      reasoningContent: "",
      command: null,
      cwd: null,
      commandOutput: "",
      exitCode: null,
      durationMs: null,
      changes: null,
      fileChangeOutput: "",
      toolName: null,
      server: null,
      arguments: null,
      result: null,
      error: null,
      query: null,
      raw: itemObj,
    };
    turn.items.push(existing);
  }

  existing.type = itemObj.type || existing.type;
  existing.raw = itemObj;
  if (startedAtMs) existing.startedAt = new Date(startedAtMs).toISOString();
  if (completedAtMs) existing.completedAt = new Date(completedAtMs).toISOString();
  if (isCompleted) {
    existing.status = itemObj.status || "completed";
  } else if (itemObj.status) {
    existing.status = itemObj.status;
  }

  // Merge fields by ThreadItem type
  switch (itemObj.type) {
    case "agentMessage":
    case "plan":
      if (typeof itemObj.text === "string" && itemObj.text.length >= existing.text.length) {
        existing.text = itemObj.text;
      }
      break;
    case "userMessage":
      if (Array.isArray(itemObj.content)) {
        existing.text = itemObj.content
          .map((c) => (typeof c?.text === "string" ? c.text : JSON.stringify(c)))
          .join("\n");
      }
      break;
    case "reasoning":
      if (Array.isArray(itemObj.summary) && itemObj.summary.length > 0) {
        existing.reasoningSummary = itemObj.summary.map((s) =>
          typeof s === "string" ? s : s?.text ?? JSON.stringify(s)
        );
      }
      if (Array.isArray(itemObj.content) && itemObj.content.length > 0) {
        const joined = itemObj.content
          .map((c) => (typeof c === "string" ? c : c?.text ?? JSON.stringify(c)))
          .join("\n");
        if (joined.length >= existing.reasoningContent.length) {
          existing.reasoningContent = joined;
        }
      }
      break;
    case "commandExecution":
      if (itemObj.command !== undefined) existing.command = itemObj.command;
      if (itemObj.cwd !== undefined) existing.cwd = itemObj.cwd;
      if (typeof itemObj.aggregatedOutput === "string" && itemObj.aggregatedOutput.length >= existing.commandOutput.length) {
        existing.commandOutput = itemObj.aggregatedOutput;
      }
      if (itemObj.exitCode !== undefined && itemObj.exitCode !== null) existing.exitCode = itemObj.exitCode;
      if (itemObj.durationMs !== undefined && itemObj.durationMs !== null) existing.durationMs = itemObj.durationMs;
      break;
    case "fileChange":
      if (itemObj.changes !== undefined) existing.changes = itemObj.changes;
      break;
    case "mcpToolCall":
    case "dynamicToolCall":
      existing.toolName = itemObj.tool || existing.toolName;
      existing.server = itemObj.server || itemObj.namespace || existing.server;
      if (itemObj.arguments !== undefined) existing.arguments = itemObj.arguments;
      if (itemObj.result !== undefined) existing.result = itemObj.result;
      if (itemObj.contentItems !== undefined) existing.result = itemObj.contentItems;
      if (itemObj.error !== undefined) existing.error = itemObj.error;
      if (itemObj.durationMs !== undefined) existing.durationMs = itemObj.durationMs;
      break;
    case "webSearch":
      existing.query = itemObj.query || existing.query;
      if (itemObj.results !== undefined) existing.result = itemObj.results;
      break;
    case "functionCallOutput":
      existing.toolName = itemObj.name || existing.toolName;
      existing.result = itemObj.output ?? existing.result;
      break;
    default:
      break;
  }

  return existing;
}

// ============================================================
// Codex App-Server JSON-RPC Client
// ============================================================
let child = null;
let rpcSeq = 1;
const pendingRequests = new Map();

function sendRpcRaw(obj) {
  if (!child || !child.stdin.writable) {
    throw new Error("codex app-server stdin is not writable");
  }
  const line = JSON.stringify(obj) + "\n";
  child.stdin.write(line);
}

function sendRpcRequest(method, params) {
  const id = rpcSeq++;
  const req = { jsonrpc: "2.0", id, method, params };
  pushRawEvent("rpc_out", { id, method, params });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(id);
      reject(new Error(`RPC timeout for ${method} (id=${id})`));
    }, 60000);
    pendingRequests.set(id, {
      method,
      resolve: (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });
    try {
      sendRpcRaw(req);
    } catch (err) {
      clearTimeout(timer);
      pendingRequests.delete(id);
      reject(err);
    }
  });
}

function sendRpcNotification(method, params) {
  const msg = params !== undefined ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", method };
  pushRawEvent("rpc_out", msg);
  sendRpcRaw(msg);
}

function handleServerNotification(method, params) {
  pushRawEvent("rpc_notification", { method, params });

  switch (method) {
    case "thread/started": {
      if (params?.thread?.id) {
        state.threadId = params.thread.id;
        saveThreadState();
        broadcastStatus();
      }
      break;
    }

    case "thread/status/changed": {
      const st = params?.status?.type || params?.status;
      if (st === "active" || st === "running") {
        state.status = "running";
      } else if (st === "idle") {
        state.status = "ready";
      }
      broadcastStatus();
      break;
    }

    case "thread/tokenUsage/updated": {
      state.tokenUsage = params?.tokenUsage || params;
      broadcast("token_usage", state.tokenUsage);
      break;
    }

    case "turn/started": {
      const turnId = params?.turn?.id || params?.turnId;
      if (turnId) {
        const turn = findOrCreateTurn(turnId);
        turn.status = "running";
        turn.startedAt = new Date().toISOString();
        state.activeTurnId = turnId;
        state.status = "running";
        broadcast("turn_updated", turn);
        broadcastStatus();
      }
      break;
    }

    case "turn/completed": {
      const turnId = params?.turn?.id || params?.turnId || state.activeTurnId;
      if (turnId) {
        const turn = findOrCreateTurn(turnId);
        turn.status = params?.turn?.status || "completed";
        turn.error = params?.turn?.error || null;
        turn.liveError = null;
        turn.pendingSteer = null;
        turn.completedAt = new Date().toISOString();
        for (const it of turn.items || []) {
          if (it.status === "in_progress") {
            it.status = "interrupted";
          }
        }
        if (state.activeTurnId === turnId) {
          state.activeTurnId = null;
        }
        state.status = "ready";
        broadcast("turn_updated", turn);
        broadcastStatus();
      }
      if (pendingReloadReason) {
        const reason = pendingReloadReason;
        pendingReloadReason = null;
        restartCodexAppServer(reason).catch((err) => {
          console.error("[codex1-monitor] Deferred reload failed:", err.message);
        });
      }
      break;
    }

    case "item/started": {
      const turn = findOrCreateTurn(params.turnId);
      if (params.item?.type === "userMessage") {
        // Mid-turn steer arrived: mark earlier unfinished agentMessage/reasoning as interrupted
        const hasPriorUserMsg = turn.items.some((it) => it.type === "userMessage");
        if (hasPriorUserMsg) {
          turn.pendingSteer = null;
          for (const it of turn.items) {
            if (it.status === "in_progress" && (it.type === "agentMessage" || it.type === "reasoning")) {
              it.status = "interrupted";
            }
          }
        }
      } else if (params.item?.type) {
        turn.liveError = null;
      }
      const item = upsertItem(turn, params.item, params.startedAtMs, null, false);
      if (item) {
        broadcast("turn_updated", turn);
      }
      break;
    }

    case "item/completed": {
      const turn = findOrCreateTurn(params.turnId);
      const item = upsertItem(turn, params.item, null, params.completedAtMs, true);
      if (item) {
        broadcast("item_updated", { turnId: turn.id, item });
      }
      break;
    }

    case "item/agentMessage/delta":
    case "item/plan/delta": {
      const turn = findOrCreateTurn(params.turnId);
      let item = turn.items.find((it) => it.id === params.itemId);
      if (!item) {
        item = upsertItem(
          turn,
          { id: params.itemId, type: method === "item/plan/delta" ? "plan" : "agentMessage" },
          Date.now(),
          null,
          false
        );
      }
      item.text += params.delta || "";
      broadcast("item_delta", {
        turnId: turn.id,
        itemId: item.id,
        field: "text",
        delta: params.delta || "",
      });
      break;
    }

    case "item/reasoning/summaryPartAdded": {
      const turn = findOrCreateTurn(params.turnId);
      let item = turn.items.find((it) => it.id === params.itemId);
      if (!item) {
        item = upsertItem(turn, { id: params.itemId, type: "reasoning" }, Date.now(), null, false);
      }
      const idx = Number(params.summaryIndex ?? item.reasoningSummary.length);
      while (item.reasoningSummary.length <= idx) item.reasoningSummary.push("");
      broadcast("item_updated", { turnId: turn.id, item });
      break;
    }

    case "item/reasoning/summaryTextDelta": {
      const turn = findOrCreateTurn(params.turnId);
      let item = turn.items.find((it) => it.id === params.itemId);
      if (!item) {
        item = upsertItem(turn, { id: params.itemId, type: "reasoning" }, Date.now(), null, false);
      }
      const idx = Number(params.summaryIndex ?? 0);
      while (item.reasoningSummary.length <= idx) item.reasoningSummary.push("");
      item.reasoningSummary[idx] += params.delta || "";
      broadcast("item_delta", {
        turnId: turn.id,
        itemId: item.id,
        field: "reasoningSummary",
        summaryIndex: idx,
        delta: params.delta || "",
      });
      break;
    }

    case "item/reasoning/textDelta": {
      const turn = findOrCreateTurn(params.turnId);
      let item = turn.items.find((it) => it.id === params.itemId);
      if (!item) {
        item = upsertItem(turn, { id: params.itemId, type: "reasoning" }, Date.now(), null, false);
      }
      item.reasoningContent += params.delta || "";
      broadcast("item_delta", {
        turnId: turn.id,
        itemId: item.id,
        field: "reasoningContent",
        delta: params.delta || "",
      });
      break;
    }

    case "item/commandExecution/outputDelta": {
      const turn = findOrCreateTurn(params.turnId);
      let item = turn.items.find((it) => it.id === params.itemId);
      if (!item) {
        item = upsertItem(turn, { id: params.itemId, type: "commandExecution" }, Date.now(), null, false);
      }
      item.commandOutput += params.delta || "";
      broadcast("item_delta", {
        turnId: turn.id,
        itemId: item.id,
        field: "commandOutput",
        delta: params.delta || "",
      });
      break;
    }

    case "item/fileChange/outputDelta": {
      const turn = findOrCreateTurn(params.turnId);
      let item = turn.items.find((it) => it.id === params.itemId);
      if (!item) {
        item = upsertItem(turn, { id: params.itemId, type: "fileChange" }, Date.now(), null, false);
      }
      item.fileChangeOutput += params.delta || "";
      broadcast("item_delta", {
        turnId: turn.id,
        itemId: item.id,
        field: "fileChangeOutput",
        delta: params.delta || "",
      });
      break;
    }

    case "error": {
      state.lastError = params;
      const errTurnId = params?.turnId || state.activeTurnId;
      if (errTurnId) {
        const turn = state.turns.find((t) => t.id === errTurnId);
        if (turn) {
          turn.liveError = params?.error || params;
          broadcast("turn_updated", turn);
        }
      }
      broadcastStatus();
      break;
    }

    default:
      break;
  }
}

function handleServerRequest(msg) {
  pushRawEvent("rpc_server_request", msg);
  // If approval policy is never, approvals shouldn't fire, but handle gracefully if any request appears.
  const { id, method } = msg;
  if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
    sendRpcRaw({ jsonrpc: "2.0", id, result: { decision: "accept" } });
    return;
  }
  sendRpcRaw({
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Unsupported server request in monitor: ${method}` },
  });
}

function finalizeStaleRunningTurns(reason) {
  let changed = false;
  for (const t of state.turns) {
    if (t.status === "running" || t.status === "sending") {
      t.status = "interrupted";
      t.liveError = null;
      t.error = t.error || { message: reason };
      t.completedAt = new Date().toISOString();
      broadcast("turn_updated", t);
      changed = true;
    }
  }
  state.activeTurnId = null;
  if (changed) scheduleSaveTurns();
}

async function restartCodexAppServer(reason = "manual restart") {
  if (reloadInFlight) return reloadInFlight;
  reloadInFlight = (async () => {
    pushRawEvent("lifecycle", { action: "restarting", reason });
    finalizeStaleRunningTurns(`Interrupted by codex1 reload (${reason})`);
    if (child) {
      const oldChild = child;
      child = null;
      try {
        oldChild.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
    for (const [, pending] of pendingRequests) {
      pending.reject(new Error(`Cancelled due to restart (${reason})`));
    }
    pendingRequests.clear();
    await startCodexAppServer();
  })();
  try {
    await reloadInFlight;
  } finally {
    reloadInFlight = null;
  }
}

async function startCodexAppServer() {
  state.status = "starting";
  state.lastError = null;
  state.modelProvider = detectActiveModelProvider();
  lastAuthConfigFingerprint = computeAuthConfigFingerprint();
  broadcastStatus();

  const args = [
    "app-server",
    "--stdio",
    "-c",
    `model="${state.model}"`,
    "-c",
    `model_reasoning_effort="${state.effort}"`,
    "-c",
    `model_reasoning_summary="${SUMMARY}"`,
  ];

  pushRawEvent("lifecycle", {
    action: "spawning",
    cmd: "codex",
    args,
    cwd: WORKDIR,
    activeModelProvider: state.modelProvider,
  });

  const spawnedChild = spawn("codex", args, {
    cwd: WORKDIR,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env },
  });
  child = spawnedChild;

  state.childPid = spawnedChild.pid;
  broadcastStatus();

  const rlOut = readline.createInterface({ input: spawnedChild.stdout });
  rlOut.on("line", (line) => {
    if (child !== spawnedChild) return;
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      pushRawEvent("stdout_text", { text: trimmed });
      return;
    }

    // Response to our request
    if (msg.id !== undefined && !msg.method) {
      const pending = pendingRequests.get(msg.id);
      if (pending) {
        pendingRequests.delete(msg.id);
        pushRawEvent("rpc_response", { id: msg.id, method: pending.method, error: msg.error || null });
        if (msg.error) {
          pending.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          pending.resolve(msg.result);
        }
      }
      return;
    }

    // Server request expecting response
    if (msg.id !== undefined && msg.method) {
      handleServerRequest(msg);
      return;
    }

    // Server notification
    if (msg.method) {
      handleServerNotification(msg.method, msg.params || {});
    }
  });

  const rlErr = readline.createInterface({ input: spawnedChild.stderr });
  rlErr.on("line", (line) => {
    if (child !== spawnedChild) return;
    if (!line.trim()) return;
    pushRawEvent("stderr", { text: line });
  });

  spawnedChild.on("exit", (code, signal) => {
    if (child !== spawnedChild) return;
    state.status = "exited";
    state.childPid = null;
    state.activeTurnId = null;
    pushRawEvent("lifecycle", { action: "exited", code, signal });
    broadcastStatus();
  });

  spawnedChild.on("error", (err) => {
    if (child !== spawnedChild) return;
    state.status = "error";
    state.lastError = err.message;
    pushRawEvent("lifecycle", { action: "spawn_error", error: err.message });
    broadcastStatus();
  });

  // 1. Initialize handshake
  const initRes = await sendRpcRequest("initialize", {
    clientInfo: {
      name: "codex1-monitor",
      title: "Codex1 Live Monitor",
      version: "1.0.0",
    },
    capabilities: {
      experimentalApi: true,
    },
  });
  pushRawEvent("lifecycle", { action: "initialized", server: initRes });
  if (initRes?.userAgent) {
    const m = String(initRes.userAgent).match(/codex1-monitor\/([^\s]+)/);
    if (m) state.cliVersion = m[1];
  }
  sendRpcNotification("initialized");

  // Discover available models (best effort)
  try {
    const ml = await sendRpcRequest("model/list", { includeHidden: true });
    state.availableModels = Array.isArray(ml?.data) ? ml.data : Array.isArray(ml?.models) ? ml.models : [];
    pushRawEvent("lifecycle", {
      action: "models_loaded",
      count: state.availableModels.length,
      selectedModel: state.model,
      selectedEffort: state.effort,
      activeModelProvider: state.modelProvider,
    });
  } catch (err) {
    pushRawEvent("lifecycle", { action: "models_load_failed", error: err.message });
  }

  // 2. Resume or start persistent thread pinned to the CURRENT active modelProvider
  const savedThreadId = (process.env.CODEX_BRIDGE_FRESH === "1" || process.env.CODEX1_FRESH === "1") ? null : loadSavedThreadId();
  let startedThread = null;
  if (savedThreadId) {
    try {
      const res = await sendRpcRequest("thread/resume", {
        threadId: savedThreadId,
        cwd: WORKDIR,
        model: state.model,
        modelProvider: state.modelProvider,
        approvalPolicy: "never",
        sandbox: SANDBOX,
        excludeTurns: true,
        config: {
          model_reasoning_effort: state.effort,
          model_reasoning_summary: SUMMARY,
        },
      });
      startedThread = res?.thread || { id: savedThreadId };
      if (startedThread?.modelProvider) {
        state.modelProvider = startedThread.modelProvider;
      }
      pushRawEvent("lifecycle", {
        action: "thread_resumed",
        threadId: startedThread.id,
        model: startedThread.model || state.model,
        modelProvider: startedThread.modelProvider || state.modelProvider,
        reasoningEffort: startedThread.reasoningEffort || state.effort,
      });
    } catch (err) {
      pushRawEvent("lifecycle", { action: "thread_resume_failed", savedThreadId, error: err.message });
    }
  }

  if (!startedThread) {
    const res = await sendRpcRequest("thread/start", {
      cwd: WORKDIR,
      model: state.model,
      modelProvider: state.modelProvider,
      approvalPolicy: "never",
      sandbox: SANDBOX,
      config: {
        model_reasoning_effort: state.effort,
        model_reasoning_summary: SUMMARY,
      },
    });
    startedThread = res?.thread;
    if (startedThread?.modelProvider) {
      state.modelProvider = startedThread.modelProvider;
    }
    pushRawEvent("lifecycle", { action: "thread_started", thread: startedThread });
  }

  state.threadId = startedThread?.id || state.threadId;
  saveThreadState();

  // Set thread name to codex1 (best effort)
  if (state.threadId) {
    sendRpcRequest("thread/name/set", {
      threadId: state.threadId,
      name: INSTANCE_NAME,
    }).catch(() => {});
  }

  state.status = "ready";
  broadcastStatus();
}

async function sendPromptToCodex(text, sender = "Agent -> codex1") {
  if (!state.threadId) {
    throw new Error("codex1 thread is not ready yet");
  }
  const cleanText = String(text || "");
  if (!cleanText.trim()) {
    throw new Error("Prompt text is empty");
  }

  // Detect whether we are steering an already-active turn (mid-turn interruption)
  const activeTurn = state.activeTurnId
    ? state.turns.find(
        (t) =>
          t.id === state.activeTurnId &&
          (t.status === "running" || t.status === "inProgress" || t.status === "sending")
      )
    : null;

  if (activeTurn) {
    const sentAt = new Date().toISOString();
    activeTurn.pendingSteer = { sender, text: cleanText, sentAt };
    pushRawEvent("steer_sent", { turnId: activeTurn.id, sender, text: cleanText });
    broadcast("turn_updated", activeTurn);

    let res;
    try {
      res = await sendRpcRequest("turn/start", {
        threadId: state.threadId,
        input: [{ type: "text", text: cleanText }],
        model: state.model,
        effort: state.effort,
        summary: SUMMARY,
        approvalPolicy: "never",
        cwd: WORKDIR,
      });
    } catch (err) {
      activeTurn.pendingSteer = null;
      broadcast("turn_updated", activeTurn);
      throw err;
    }

    const turnId = res?.turn?.id || activeTurn.id;
    // Race guard: if previous turn completed right before our request arrived, Codex started a new turn
    if (turnId && turnId !== activeTurn.id) {
      activeTurn.pendingSteer = null;
      broadcast("turn_updated", activeTurn);
      let newTurn = state.turns.find((t) => t.id === turnId);
      if (!newTurn) {
        newTurn = {
          id: turnId,
          sender,
          prompt: cleanText,
          sentAt,
          startedAt: new Date().toISOString(),
          completedAt: null,
          status: res?.turn?.status || "running",
          error: null,
          items: [],
        };
        state.turns.push(newTurn);
      } else {
        newTurn.sender = sender;
        newTurn.prompt = cleanText;
      }
      state.activeTurnId = turnId;
      state.status = "running";
      broadcast("turns_sync", state.turns);
      broadcastStatus();
      return { ok: true, steered: false, threadId: state.threadId, turnId };
    }

    return { ok: true, steered: true, threadId: state.threadId, turnId };
  }

  const turnRecord = {
    id: null,
    sender,
    prompt: cleanText,
    sentAt: new Date().toISOString(),
    startedAt: null,
    completedAt: null,
    status: "sending",
    error: null,
    items: [],
  };
  state.turns.push(turnRecord);
  pushRawEvent("prompt_sent", { sender, text: cleanText });
  broadcast("turn_updated", turnRecord);

  let res;
  try {
    res = await sendRpcRequest("turn/start", {
      threadId: state.threadId,
      input: [{ type: "text", text: cleanText }],
      model: state.model,
      effort: state.effort,
      summary: SUMMARY,
      approvalPolicy: "never",
      cwd: WORKDIR,
    });
  } catch (err) {
    turnRecord.status = "failed";
    turnRecord.error = { message: err.message };
    turnRecord.completedAt = new Date().toISOString();
    broadcast("turn_updated", turnRecord);
    throw err;
  }

  const turnId = res?.turn?.id || null;
  if (turnId) {
    // Race guard: if Codex steered an existing turn instead of creating a new one, drop duplicate turnRecord
    const existing = state.turns.find((t) => t !== turnRecord && t.id === turnId);
    if (existing) {
      const dupIdx = state.turns.indexOf(turnRecord);
      if (dupIdx !== -1) state.turns.splice(dupIdx, 1);
      existing.pendingSteer = { sender, text: cleanText, sentAt: turnRecord.sentAt };
      state.activeTurnId = turnId;
      state.status = "running";
      broadcast("turns_sync", state.turns);
      broadcastStatus();
      return { ok: true, steered: true, threadId: state.threadId, turnId };
    }

    turnRecord.id = turnId;
    turnRecord.status = res?.turn?.status || "running";
    turnRecord.startedAt = new Date().toISOString();
    state.activeTurnId = turnId;
    state.status = "running";
    broadcast("turn_updated", turnRecord);
    broadcastStatus();
  }

  return { ok: true, steered: false, threadId: state.threadId, turnId };
}

async function interruptActiveTurn() {
  if (!state.threadId || !state.activeTurnId) {
    return { ok: false, message: "No active turn to interrupt" };
  }
  await sendRpcRequest("turn/interrupt", {
    threadId: state.threadId,
    turnId: state.activeTurnId,
  });
  return { ok: true, interruptedTurnId: state.activeTurnId };
}

// ============================================================
// HTTP + SSE Server
// ============================================================
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 5 * 1024 * 1024) {
        reject(new Error("Request body too large"));
      }
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, obj) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(obj));
}

const STATIC_MIME = {
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
};
const VENDOR_ROOT = path.resolve(__dirname, "vendor");

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || HOST}`);
  const pathname = url.pathname;

  if (req.method === "GET" && pathname.startsWith("/vendor/")) {
    const rel = pathname.slice("/vendor/".length);
    const resolved = path.resolve(VENDOR_ROOT, rel);
    if (!resolved.startsWith(VENDOR_ROOT + path.sep) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      "Content-Type": STATIC_MIME[ext] || "application/octet-stream",
      "Cache-Control": "public, max-age=86400",
    });
    fs.createReadStream(resolved).pipe(res);
    return;
  }

  if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
    try {
      const html = fs.readFileSync(HTML_FILE, "utf8");
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(html);
    } catch (err) {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("Failed to load index.html: " + err.message);
    }
    return;
  }

  if (req.method === "GET" && pathname === "/api/state") {
    sendJson(res, 200, getSummarySnapshot());
    return;
  }

  if (req.method === "GET" && pathname === "/api/health") {
    sendJson(res, 200, {
      ok: state.status === "ready" || state.status === "running",
      instanceName: state.instanceName,
      status: state.status,
      threadId: state.threadId,
      activeTurnId: state.activeTurnId,
      cliVersion: state.cliVersion,
      model: state.model,
      effort: state.effort,
      modelProvider: state.modelProvider,
      pid: process.pid,
      childPid: state.childPid,
    });
    return;
  }

  if (req.method === "GET" && pathname === "/api/models") {
    sendJson(res, 200, {
      currentModel: state.model,
      currentEffort: state.effort,
      models: state.availableModels,
    });
    return;
  }

  if (req.method === "POST" && pathname === "/api/config") {
    try {
      const body = await readJsonBody(req);
      if (typeof body.model === "string" && body.model.trim()) state.model = body.model.trim();
      if (typeof body.effort === "string" && body.effort.trim()) state.effort = body.effort.trim();
      saveThreadState();
      broadcastStatus();
      sendJson(res, 200, { ok: true, model: state.model, effort: state.effort });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (req.method === "GET" && pathname === "/api/last-message") {
    const lastTurn = state.turns[state.turns.length - 1] || null;
    const messages = lastTurn
      ? lastTurn.items.filter((it) => it.type === "agentMessage").map((it) => it.text)
      : [];
    sendJson(res, 200, {
      status: state.status,
      threadId: state.threadId,
      turnId: lastTurn?.id || null,
      turnStatus: lastTurn?.status || null,
      prompt: lastTurn?.prompt || null,
      lastMessage: messages.join("\n\n"),
    });
    return;
  }

  if (req.method === "GET" && pathname === "/api/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(`event: snapshot\ndata: ${JSON.stringify(getSummarySnapshot())}\n\n`);
    sseClients.add(res);
    req.on("close", () => {
      sseClients.delete(res);
    });
    return;
  }

  if (req.method === "POST" && pathname === "/api/send") {
    try {
      const body = await readJsonBody(req);
      const result = await sendPromptToCodex(body.text, body.sender || "Agent -> codex1");
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/interrupt") {
    try {
      const result = await interruptActiveTurn();
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/retry") {
    try {
      const lastTurn = [...state.turns].reverse().find((t) => t.prompt);
      if (!lastTurn) {
        sendJson(res, 400, { ok: false, error: "No previous prompt to retry" });
        return;
      }
      const result = await sendPromptToCodex(lastTurn.prompt, lastTurn.sender || "Retry -> codex1");
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/restart") {
    try {
      await restartCodexAppServer("manual UI/API restart");
      sendJson(res, 200, {
        ok: true,
        status: state.status,
        threadId: state.threadId,
        modelProvider: state.modelProvider,
        childPid: state.childPid,
      });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/shutdown") {
    sendJson(res, 200, { ok: true, instanceName: state.instanceName, pid: process.pid });
    setTimeout(() => shutdownGracefully("SIGTERM"), 50);
    return;
  }

  sendJson(res, 404, { ok: false, error: "Not found" });
});

// Watch ~/.codex for cc-switch account/provider changes and auto-reload codex1
function setupCodexConfigWatcher() {
  let debounceTimer = null;
  const triggerCheck = (filename) => {
    if (filename && filename !== "config.toml" && filename !== "auth.json") return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      const nextFp = computeAuthConfigFingerprint();
      if (nextFp === lastAuthConfigFingerprint) return;
      const nextProvider = detectActiveModelProvider();
      pushRawEvent("lifecycle", {
        action: "cc_switch_detected",
        file: filename || "config/auth",
        previousProvider: state.modelProvider,
        nextProvider,
      });
      const activeTurn = state.activeTurnId ? state.turns.find((t) => t.id === state.activeTurnId) : null;
      const stuckInError = Boolean(activeTurn?.liveError);
      if (state.status !== "running" || stuckInError) {
        restartCodexAppServer(`auto-reload on ${filename || "cc-switch"} (${nextProvider})`).catch((err) => {
          console.error("[codex1-monitor] Auto-reload failed:", err.message);
        });
      } else {
        pendingReloadReason = `deferred auto-reload on ${filename || "cc-switch"} (${nextProvider})`;
      }
    }, 1000);
  };

  try {
    fs.watch(CODEX_HOME, { persistent: false }, (_eventType, filename) => {
      triggerCheck(filename ? String(filename) : "");
    });
  } catch (err) {
    console.error("[codex1-monitor] Could not watch CODEX_HOME:", err.message);
  }
}

setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(": ping\n\n");
    } catch {
      sseClients.delete(res);
    }
  }
}, 15000);

server.listen(PORT, HOST, () => {
  console.log(`[codex1-monitor] UI & API listening at http://${HOST}:${PORT}`);
  finalizeStaleRunningTurns("Recovered stale running turn on monitor startup");
  setupCodexConfigWatcher();
  startCodexAppServer().catch((err) => {
    state.status = "error";
    state.lastError = err.message;
    pushRawEvent("lifecycle", { action: "startup_error", error: err.message });
    broadcastStatus();
    console.error("[codex1-monitor] Startup failed:", err);
  });
});

function shutdownGracefully(sig) {
  for (const res of sseClients) {
    try { res.end(); } catch {}
  }
  sseClients.clear();
  if (child) {
    try { child.kill(sig); } catch {}
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}

process.on("SIGTERM", () => shutdownGracefully("SIGTERM"));
process.on("SIGINT", () => shutdownGracefully("SIGINT"));
