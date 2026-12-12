#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVER_JS="$SCRIPT_DIR/server.mjs"

CMD="${1:-help}"
shift || true

NAME="codex1"
PORT="47821"
HOST="127.0.0.1"
CWD="$(pwd)"
MODEL=""
EFFORT=""
SANDBOX="workspace-write"
DATA_DIR=""
FRESH="0"
SENDER=""

usage() {
  cat <<'EOF'
Usage: codex-bridge.sh <command> [options] [args]

Commands:
  start     [--name codex1] [--port 47821] [--cwd DIR] [--model M] [--effort E] [--sandbox MODE] [--data-dir DIR] [--fresh]
  status    [--port 47821]
  send      [--port 47821] [--sender LABEL] <prompt | ->
  last      [--port 47821]
  interrupt [--port 47821]
  restart   [--port 47821]
  config    [--port 47821] [--model M] [--effort E]
  stop      [--port 47821]
EOF
}

POS_ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --name)     NAME="$2"; shift 2 ;;
    --port)     PORT="$2"; shift 2 ;;
    --host)     HOST="$2"; shift 2 ;;
    --cwd)      CWD="$2"; shift 2 ;;
    --model)    MODEL="$2"; shift 2 ;;
    --effort)   EFFORT="$2"; shift 2 ;;
    --sandbox)  SANDBOX="$2"; shift 2 ;;
    --data-dir) DATA_DIR="$2"; shift 2 ;;
    --sender)   SENDER="$2"; shift 2 ;;
    --fresh)    FRESH="1"; shift 1 ;;
    -h|--help)  usage; exit 0 ;;
    *)          POS_ARGS+=("$1"); shift 1 ;;
  esac
done

BASE_URL="http://${HOST}:${PORT}"

case "$CMD" in
  start)
    if curl -sf "$BASE_URL/api/health" >/dev/null 2>&1; then
      echo "Already running at $BASE_URL"
      curl -s "$BASE_URL/api/health"
      echo ""
      exit 0
    fi
    if [[ -z "$DATA_DIR" ]]; then
      DATA_DIR="$CWD/.codex-bridge/$NAME"
    fi
    mkdir -p "$DATA_DIR"
    LOG_FILE="$DATA_DIR/server.log"
    env \
      CODEX_BRIDGE_NAME="$NAME" \
      CODEX_BRIDGE_PORT="$PORT" \
      CODEX_BRIDGE_HOST="$HOST" \
      CODEX_BRIDGE_CWD="$CWD" \
      CODEX_BRIDGE_DATA_DIR="$DATA_DIR" \
      CODEX_BRIDGE_SANDBOX="$SANDBOX" \
      CODEX_BRIDGE_FRESH="$FRESH" \
      ${MODEL:+CODEX_BRIDGE_MODEL="$MODEL"} \
      ${EFFORT:+CODEX_BRIDGE_EFFORT="$EFFORT"} \
      nohup node "$SERVER_JS" </dev/null >>"$LOG_FILE" 2>&1 &
    PID="$!"
    for _ in $(seq 1 40); do
      sleep 0.5
      OUT="$(curl -s "$BASE_URL/api/health" 2>/dev/null || true)"
      if echo "$OUT" | grep -q '"ok":true'; then
        echo "URL: $BASE_URL"
        echo "$OUT"
        exit 0
      fi
    done
    echo "Failed to start codex-bridge (pid=$PID). Log: $LOG_FILE" >&2
    tail -n 30 "$LOG_FILE" >&2 || true
    exit 1
    ;;

  status)
    curl -s "$BASE_URL/api/health"
    echo ""
    ;;

  send)
    if [[ ${#POS_ARGS[@]} -gt 0 && "${POS_ARGS[0]}" != "-" ]]; then
      PROMPT="${POS_ARGS[*]}"
    else
      PROMPT="$(cat)"
    fi
    if [[ -z "$SENDER" ]]; then
      SENDER="Agent -> ${NAME}"
    fi
    python3 - "$BASE_URL" "$SENDER" "$PROMPT" <<'PY'
import json, sys, urllib.request
base_url, sender, prompt = sys.argv[1], sys.argv[2], sys.argv[3]
req = urllib.request.Request(
    base_url + "/api/send",
    data=json.dumps({"text": prompt, "sender": sender}, ensure_ascii=False).encode("utf-8"),
    headers={"Content-Type": "application/json"},
    method="POST",
)
with urllib.request.urlopen(req, timeout=30) as resp:
    print(resp.read().decode("utf-8"))
PY
    ;;

  last)
    curl -s "$BASE_URL/api/last-message"
    echo ""
    ;;

  interrupt)
    curl -s -X POST "$BASE_URL/api/interrupt"
    echo ""
    ;;

  restart)
    curl -s -X POST "$BASE_URL/api/restart"
    echo ""
    ;;

  config)
    python3 - "$BASE_URL" "$MODEL" "$EFFORT" <<'PY'
import json, sys, urllib.request
base_url, model, effort = sys.argv[1], sys.argv[2], sys.argv[3]
payload = {}
if model: payload["model"] = model
if effort: payload["effort"] = effort
req = urllib.request.Request(
    base_url + "/api/config",
    data=json.dumps(payload).encode("utf-8"),
    headers={"Content-Type": "application/json"},
    method="POST",
)
with urllib.request.urlopen(req, timeout=15) as resp:
    print(resp.read().decode("utf-8"))
PY
    ;;

  stop)
    curl -s -X POST "$BASE_URL/api/shutdown"
    echo ""
    ;;

  *)
    usage
    exit 1
    ;;
esac
