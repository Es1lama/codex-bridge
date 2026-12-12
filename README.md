# codex-bridge

An Agent Skill (shared by **OpenCode** and **Antigravity / AGY**) for piloting long-lived named **Codex CLI** (`codex app-server`) sessions with a zero-dependency real-time HTML monitor.

## Features

- **Persistent Named Sessions**: Manages long-lived `codex app-server --stdio` threads (`codex1`, `codex2`, ...) with persistent `state.json`, `turns.json`, and `events.jsonl`.
- **Real-Time HTML Live Monitor** (pure Node.js built-ins + SSE, zero external npm dependencies):
  - Live streaming of sent prompts, reasoning/thinking, shell commands, file diffs, MCP/tool calls, final Markdown responses, and raw JSON-RPC protocol stream.
  - **Dual-format Offline KaTeX**: Vendored local KaTeX rendering both `\[...\]` / `\(...\)` and `$$...$$` / `$...$` while protecting currency (`$0.03`, `$140`, etc.) and code blocks.
  - **Mid-Turn Steer (插话打断)**: Sending a message while Codex is streaming injects cleanly as an inline Steer card inside the active turn and marks the interrupted partial reply.
  - **Selection-Safe Native Scroll + One-Click Copy**: Native document scroll with smart bottom-pinning, active-selection DOM protection, and per-message copy buttons.
- **Provider & `cc-switch` Auto-Reload**: Auto-detects active model and `model_provider` from `~/.codex/config.toml` and watches `~/.codex/config.toml` & `auth.json` for seamless reload.

## Requirements

- `codex` CLI (with `codex app-server` support)
- Node.js 18+
- Python 3 (used only by the CLI helper for JSON encoding)

## Install & Share Across OpenCode and AGY

Clone into your canonical shared skills directory and symlink to AGY so both tools share one single copy:

```bash
git clone https://github.com/Es1lama/codex-bridge.git ~/.agents/skills/codex-bridge
chmod +x ~/.agents/skills/codex-bridge/scripts/codex-bridge.sh

# Share the exact same directory with Antigravity (AGY)
mkdir -p ~/.gemini/config/skills ~/.gemini/antigravity-cli/skills
ln -sfn ~/.agents/skills/codex-bridge ~/.gemini/config/skills/codex-bridge
ln -sfn ~/.agents/skills/codex-bridge ~/.gemini/antigravity-cli/skills/codex-bridge
```

## Quick Usage

```bash
# Start a persistent session + web monitor (http://127.0.0.1:47821)
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh start \
  --name codex1 \
  --port 47821 \
  --cwd "$(pwd)" \
  --model gpt-6.3-astra \
  --effort high

# Send a prompt (or mid-turn steer if currently running)
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh send --port 47821 "Hello Codex"

# Check status / read latest output / switch model / stop
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh status --port 47821
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh last --port 47821
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh config --port 47821 --model gpt-6.3-astra --effort high
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh stop --port 47821
```

## Repository Structure

```text
codex-bridge/
├── SKILL.md                  # Concise skill specification (OpenCode + AGY shared)
├── README.md
├── LICENSE
└── scripts/
    ├── codex-bridge.sh       # CLI wrapper (start/status/send/last/config/interrupt/restart/stop)
    ├── server.mjs            # Persistent codex app-server JSON-RPC + HTTP/SSE bridge
    ├── index.html            # Live HTML monitor UI
    └── vendor/katex/         # Local vendored KaTeX + fonts (offline-ready)
```
