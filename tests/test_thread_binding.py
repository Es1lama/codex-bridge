"""Exercise the bridge launcher and HTTP API with a local Codex protocol stub."""

import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import unittest
from urllib.request import urlopen


BRIDGE = Path(__file__).resolve().parents[1] / "scripts" / "codex-bridge.sh"
THREAD = "fixture-original-thread"
OTHER = "fixture-other-thread"

STUB = r"""
import json
from pathlib import Path
import sys

for line in sys.stdin:
    req = json.loads(line)
    if "id" not in req:
        continue
    method = req["method"]
    result = {}
    error = None
    if method == "model/list":
        result = {"data": []}
    elif method in ("thread/start", "thread/resume"):
        target = req["params"].get("threadId", "fixture-original-thread")
        mode_file = Path(".resume-mode")
        mode = mode_file.read_text() if mode_file.exists() else "ok"
        if method == "thread/resume" and mode == "fail":
            error = {"code": -32600, "message": "fixture: provider cannot resume this thread"}
        else:
            if method == "thread/resume" and mode == "wrong":
                target = "fixture-other-thread"
            result = {"thread": {"id": target}, "model": "fixture-model"}
    response = {"id": req["id"]}
    response.update({"error": error} if error else {"result": result})
    print(json.dumps(response), flush=True)
    if method == "thread/name/set":
        print(json.dumps({
            "method": "thread/started",
            "params": {"thread": {"id": "fixture-other-thread"}},
        }), flush=True)
"""


class BridgeFixture(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.data = self.root / ".codex-bridge" / "fixture"
        fake = self.root / "codex"
        fake.write_text("#!/usr/bin/env python3\n" + STUB, encoding="utf-8")
        fake.chmod(0o700)
        self.env = dict(os.environ, PATH=f"{tmp.name}{os.pathsep}{os.environ['PATH']}")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = str(sock.getsockname()[1])
        self.addCleanup(self.stop)

    def command(self, action, *args, check=True):
        return subprocess.run(
            [BRIDGE, action, "--port", self.port, *args],
            cwd=self.root, env=self.env, capture_output=True, text=True,
            check=check, timeout=20,
        )

    def start(self, *args, check=True):
        return self.command("start", "--name", "fixture", *args, check=check)

    def stop(self):
        self.command("stop", check=False)
        for _ in range(30):
            try:
                with urlopen(f"http://127.0.0.1:{self.port}/api/health", timeout=1):
                    pass
            except OSError:
                return
            time.sleep(0.05)
        self.fail("Bridge failed to stop")

    def health(self):
        return json.loads(self.command("status").stdout)

    def calls(self):
        with (self.data / "events.jsonl").open(encoding="utf-8") as events:
            rows = (json.loads(line) for line in events)
            return [r["payload"]["method"] for r in rows if r["kind"] == "rpc_out"]


class ThreadBindingTest(BridgeFixture):
    def test_fresh_creates_once_and_foreign_thread_events_cannot_change_binding(self):
        self.start("--fresh")
        self.assertEqual(self.health()["threadId"], THREAD)
        self.command("restart", "--thread", THREAD)
        self.assertEqual(self.health()["threadId"], THREAD)
        self.assertEqual(self.calls().count("thread/start"), 1)
        self.assertEqual(self.calls().count("thread/resume"), 1)

        for action in ("status", "last", "send", "config", "restart", "stop"):
            args = ("example prompt",) if action == "send" else ()
            if action == "config":
                args = ("--effort", "high")
            result = self.command(action, "--thread", OTHER, *args, check=False)
            self.assertNotEqual(result.returncode, 0, action)
        self.assertNotIn("turn/start", self.calls())

        self.stop()
        self.assertIn("--fresh requires", self.start("--fresh", check=False).stderr)
        self.assertIn("Instance is bound", self.start("--thread", OTHER, check=False).stderr)
        self.start()
        self.assertEqual(self.health()["threadId"], THREAD)
        self.assertEqual(self.calls().count("thread/start"), 1)

    def test_explicit_binding_survives_resume_errors_and_mismatched_rpc_replies(self):
        mode = self.root / ".resume-mode"
        mode.write_text("fail", encoding="utf-8")
        failed = self.start("--thread", THREAD, check=False)
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn("provider cannot resume", failed.stderr)
        self.assertEqual(self.health()["status"], "error")
        self.assertEqual(self.health()["threadId"], THREAD)

        mode.write_text("wrong", encoding="utf-8")
        self.assertNotEqual(self.command("restart", "--thread", THREAD, check=False).returncode, 0)
        self.assertEqual(self.health()["status"], "error")
        self.assertEqual(self.health()["threadId"], THREAD)
        self.assertNotIn("thread/start", self.calls())

        mode.unlink()
        self.command("restart", "--thread", THREAD)
        self.assertEqual(self.health()["status"], "ready")
        self.assertEqual(self.health()["threadId"], THREAD)
        self.assertEqual(json.loads((self.data / "state.json").read_bytes())["threadId"], THREAD)
        self.assertNotIn("thread/start", self.calls())


if __name__ == "__main__":
    unittest.main()
