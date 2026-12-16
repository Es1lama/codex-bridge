#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVER_JS="$SCRIPT_DIR/server.mjs"

CMD="${1:-help}"
shift || true

if [[ "$CMD" == "relay" ]]; then
  exec python3 "$SCRIPT_DIR/relay.py" "$@"
fi

NAME="codex1"
PORT="47821"
HOST="127.0.0.1"
CWD="$(pwd)"
MODEL=""
EFFORT=""
SERVICE_TIER=""
HAS_SERVICE_TIER="0"
SANDBOX="workspace-write"
DATA_DIR=""
FRESH="0"
THREAD_ID=""
SENDER=""

usage() {
  cat <<'EOF'
Usage: codex-bridge.sh <command> [options] [args]

Commands:
  start     [--name codex1] [--port 47821] [--cwd DIR] [--thread ID | --fresh] [--model M] [--effort E] [--service-tier priority|default|flex | --fast | --standard | --no-fast] [--sandbox MODE] [--data-dir DIR]
  status    [--port 47821] [--thread ID]
  send      [--port 47821] [--thread ID] [--sender LABEL] <prompt | ->
  relay     --port PORT --thread ID --session OPENCODE_ID --seq N [N ...] [--note FILE] [--send]
  last      [--port 47821] [--thread ID]
  interrupt [--port 47821] [--thread ID]
  restart   [--port 47821] [--thread ID]
  config    [--port 47821] [--thread ID] [--model M] [--effort E] [--service-tier priority|default|flex | --fast | --standard | --no-fast]
  stop      [--port 47821] [--thread ID]
EOF
}

POS_ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --name)         NAME="${2:?Missing value for --name}"; shift 2 ;;
    --name=*)       NAME="${1#*=}"; shift 1 ;;
    --port)         PORT="${2:?Missing value for --port}"; shift 2 ;;
    --port=*)       PORT="${1#*=}"; shift 1 ;;
    --host)         HOST="${2:?Missing value for --host}"; shift 2 ;;
    --host=*)       HOST="${1#*=}"; shift 1 ;;
    --cwd)          CWD="${2:?Missing value for --cwd}"; shift 2 ;;
    --cwd=*)        CWD="${1#*=}"; shift 1 ;;
    --model)        MODEL="${2:?Missing value for --model}"; shift 2 ;;
    --model=*)      MODEL="${1#*=}"; shift 1 ;;
    --effort)       EFFORT="${2:?Missing value for --effort}"; shift 2 ;;
    --effort=*)     EFFORT="${1#*=}"; shift 1 ;;
    --service-tier|--tier)
      SERVICE_TIER="${2:?Missing value for $1}"; HAS_SERVICE_TIER="1"; shift 2 ;;
    --service-tier=*|--tier=*)
      SERVICE_TIER="${1#*=}"; HAS_SERVICE_TIER="1"; shift 1 ;;
    --fast)         SERVICE_TIER="priority"; HAS_SERVICE_TIER="1"; shift 1 ;;
    --fast=*)
      _fval="$(printf '%s' "${1#*=}" | tr '[:upper:]' '[:lower:]')"
      case "$_fval" in
        1|true|on|yes|fast|priority) SERVICE_TIER="priority" ;;
        0|false|off|no|default|standard|normal|none|"") SERVICE_TIER="default" ;;
        *) SERVICE_TIER="${1#*=}" ;;
      esac
      HAS_SERVICE_TIER="1"; shift 1 ;;
    --standard|--no-fast)
      SERVICE_TIER="default"; HAS_SERVICE_TIER="1"; shift 1 ;;
    --sandbox)      SANDBOX="${2:?Missing value for --sandbox}"; shift 2 ;;
    --sandbox=*)    SANDBOX="${1#*=}"; shift 1 ;;
    --data-dir)     DATA_DIR="${2:?Missing value for --data-dir}"; shift 2 ;;
    --data-dir=*)   DATA_DIR="${1#*=}"; shift 1 ;;
    --thread)       THREAD_ID="${2:?Missing value for --thread}"; shift 2 ;;
    --thread=*)     THREAD_ID="${1#*=}"; : "${THREAD_ID:?Missing value for --thread}"; shift 1 ;;
    --sender)       SENDER="${2:?Missing value for --sender}"; shift 2 ;;
    --sender=*)     SENDER="${1#*=}"; shift 1 ;;
    --fresh)        FRESH="1"; shift 1 ;;
    -h|--help)      usage; exit 0 ;;
    *)              POS_ARGS+=("$1"); shift 1 ;;
  esac
done

BASE_URL="http://${HOST}:${PORT}"

bridge_request() {
  python3 - "$BASE_URL/$1" "$2" "$THREAD_ID" <<'PY'
import json, sys, urllib.error, urllib.request
url, method, thread_id = sys.argv[1:]
payload = {"expectedThreadId": thread_id} if thread_id else {}
data = json.dumps(payload).encode() if method == "POST" else None
request = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"})
try:
    with urllib.request.urlopen(request, timeout=70) as response:
        raw = response.read().decode("utf-8")
except urllib.error.HTTPError as err:
    sys.exit(err.read().decode("utf-8", errors="replace") or f"HTTP {err.code}")
except urllib.error.URLError as err:
    sys.exit(str(err.reason))
if method == "GET" and thread_id and json.loads(raw).get("threadId") != thread_id:
    sys.exit(f"Port does not serve Codex thread {thread_id}.")
print(raw)
PY
}

case "$CMD" in
  start)
    DATA_DIR="${DATA_DIR:-$CWD/.codex-bridge/$NAME}"
    if OUT="$(curl -sf --max-time 2 "$BASE_URL/api/health" 2>/dev/null)"; then
      python3 - "$OUT" "$NAME" "$CWD" "$DATA_DIR" "$THREAD_ID" "$FRESH" <<'PY'
import json, os, sys
raw, name, cwd, data_dir, thread_id, fresh = sys.argv[1:]
running = json.loads(raw)
if fresh == "1" or running.get("instanceName") != name or (
    running.get("cwd") and os.path.realpath(running["cwd"]) != os.path.realpath(cwd)
) or (
    running.get("dataDir") and os.path.realpath(running["dataDir"]) != os.path.realpath(data_dir)
) or (thread_id and running.get("threadId") != thread_id):
    sys.exit(f"Port is occupied by {running.get('instanceName')} (thread {running.get('threadId')}).")
if running.get("status") == "error":
    sys.exit(running.get("lastError") or "Bridge could not open its bound thread.")
PY
      echo "Already running at $BASE_URL"
      printf '%s\n' "$OUT"
      if [[ -n "$MODEL" || -n "$EFFORT" || "$HAS_SERVICE_TIER" == "1" ]]; then
        echo "Note: already running; startup flags (--model/--effort/--fast/--standard/--service-tier) were NOT applied. Use 'codex-bridge.sh config --port $PORT ...' to update live." >&2
      fi
      exit 0
    fi
    if [[ "$HAS_SERVICE_TIER" == "1" && -z "$SERVICE_TIER" ]]; then
      SERVICE_TIER="default"
    fi
    mkdir -p "$DATA_DIR"
    LOG_FILE="$DATA_DIR/server.log"
    ENV_ARGS=(
      "CODEX_BRIDGE_NAME=$NAME"
      "CODEX_BRIDGE_PORT=$PORT"
      "CODEX_BRIDGE_HOST=$HOST"
      "CODEX_BRIDGE_CWD=$CWD"
      "CODEX_BRIDGE_DATA_DIR=$DATA_DIR"
      "CODEX_BRIDGE_SANDBOX=$SANDBOX"
      "CODEX_BRIDGE_FRESH=$FRESH"
      "CODEX_BRIDGE_THREAD_ID=$THREAD_ID"
    )
    if [[ -n "$MODEL" ]]; then ENV_ARGS+=("CODEX_BRIDGE_MODEL=$MODEL"); fi
    if [[ -n "$EFFORT" ]]; then ENV_ARGS+=("CODEX_BRIDGE_EFFORT=$EFFORT"); fi
    if [[ "$HAS_SERVICE_TIER" == "1" ]]; then ENV_ARGS+=("CODEX_BRIDGE_SERVICE_TIER=$SERVICE_TIER"); fi
    env "${ENV_ARGS[@]}" \
      nohup node "$SERVER_JS" </dev/null >>"$LOG_FILE" 2>&1 &
    PID="$!"
    for _ in $(seq 1 40); do
      sleep 0.5
      OUT="$(curl -s "$BASE_URL/api/health" 2>/dev/null || true)"
      if echo "$OUT" | grep -q "\"pid\":$PID," && echo "$OUT" | grep -q '"ok":true'; then
        echo "URL: $BASE_URL"
        echo "$OUT"
        exit 0
      fi
      if ! kill -0 "$PID" 2>/dev/null ||
        { echo "$OUT" | grep -q "\"pid\":$PID," && echo "$OUT" | grep -q '"status":"error"'; }; then
        break
      fi
    done
    echo "Failed to start codex-bridge (pid=$PID). Log: $LOG_FILE" >&2
    tail -n 30 "$LOG_FILE" >&2 || true
    exit 1
    ;;

  status)
    bridge_request api/health GET
    ;;

  send)
    READ_STDIN=0
    PROMPT=""
    if [[ ${#POS_ARGS[@]} -gt 0 && "${POS_ARGS[0]}" != "-" ]]; then
      PROMPT="${POS_ARGS[*]}"
    else
      READ_STDIN=1
    fi
    if [[ -z "$SENDER" ]]; then
      SENDER="Agent -> ${NAME}"
    fi
    python3 -c "$(cat <<'PY'
import json, sys, urllib.error, urllib.request
base_url, sender, prompt, read_stdin, thread_id = sys.argv[1:]
if read_stdin == "1":
    prompt = sys.stdin.read()
payload = {"text": prompt, "sender": sender}
if thread_id:
    payload["expectedThreadId"] = thread_id
req = urllib.request.Request(
    base_url + "/api/send",
    data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
    headers={"Content-Type": "application/json"},
    method="POST",
)
try:
    with urllib.request.urlopen(req, timeout=30) as resp:
        print(resp.read().decode("utf-8"))
except urllib.error.HTTPError as err:
    body = err.read().decode("utf-8", errors="replace")
    print(body or f"HTTP {err.code}: {err.reason}", file=sys.stderr)
    sys.exit(1)
PY
)" "$BASE_URL" "$SENDER" "$PROMPT" "$READ_STDIN" "$THREAD_ID"
    ;;

  last)
    bridge_request api/last-message GET
    ;;

  interrupt)
    bridge_request api/interrupt POST
    ;;

  restart)
    bridge_request api/restart POST
    ;;

  config)
    python3 - "$BASE_URL" "$MODEL" "$EFFORT" "$HAS_SERVICE_TIER" "$SERVICE_TIER" "$THREAD_ID" <<'PY'
import json, sys, urllib.error, urllib.request
base_url, model, effort, has_tier, tier, thread_id = sys.argv[1:]
payload = {}
if model:
    payload["model"] = model
if effort:
    payload["effort"] = effort
if has_tier == "1":
    t = tier.strip().lower()
    if t in ("", "default", "standard", "none", "off", "normal", "false"):
        payload["serviceTier"] = None
    elif t in ("fast", "priority", "true"):
        payload["serviceTier"] = "priority"
    else:
        payload["serviceTier"] = tier.strip()
if not payload:
    try:
        with urllib.request.urlopen(base_url + "/api/health", timeout=15) as resp:
            h = json.loads(resp.read().decode("utf-8"))
        if thread_id and h.get("threadId") != thread_id:
            sys.exit(f"Port does not serve Codex thread {thread_id}.")
        print(json.dumps({
            "ok": h.get("ok"),
            "model": h.get("model"),
            "effort": h.get("effort"),
            "serviceTier": h.get("serviceTier"),
        }, ensure_ascii=False))
    except urllib.error.HTTPError as err:
        print(err.read().decode("utf-8", errors="replace") or f"HTTP {err.code}", file=sys.stderr)
        sys.exit(1)
    sys.exit(0)
if thread_id:
    payload["expectedThreadId"] = thread_id
req = urllib.request.Request(
    base_url + "/api/config",
    data=json.dumps(payload).encode("utf-8"),
    headers={"Content-Type": "application/json"},
    method="POST",
)
try:
    with urllib.request.urlopen(req, timeout=15) as resp:
        print(resp.read().decode("utf-8"))
except urllib.error.HTTPError as err:
    body = err.read().decode("utf-8", errors="replace")
    print(body or f"HTTP {err.code}: {err.reason}", file=sys.stderr)
    sys.exit(1)
PY
    ;;

  stop)
    bridge_request api/shutdown POST
    ;;

  *)
    usage
    exit 1
    ;;
esac
