"""Read a linked report over the real HTTP route without launching a real session."""
import json
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import test_thread_binding as binding


class ReplyFileTest(binding.BridgeFixture):
    def test_only_reply_links_in_allowed_projects(self):
        project = self.root / "project"
        project.mkdir()
        self.data = project / ".codex-bridge" / "fixture"
        self.data.mkdir(parents=True)
        cwd = self.root / "session"
        cwd.mkdir()
        report = project / "讨论 & draft (2).html"
        html = "<h1>讨论稿</h1>"
        report.write_text(html)
        (cwd / "a b.txt").write_text("abc")
        (project / ".hidden.txt").write_text("hidden")
        private = self.root / "outside.txt"
        private.write_text("private")
        (project / "moved.txt").symlink_to(private)
        content = (f"`[code]({private})` [web](https://example.org) [报告](<{report}>) "
                   f"[plain](a%20b.txt) [file URI]({report.as_uri()}) "
                   f"[hidden]({project}/.hidden.txt) [symlink]({project}/moved.txt) "
                   f"[outside]({private}) [traversal](../outside.txt) [missing](gone.md)")
        items = [{"id": t, "type": t, "text": content} for t in ["agentMessage", "userMessage"]]
        (self.data / "turns.json").write_text(json.dumps([{"status":"completed","items":items}]))
        self.start("--cwd", str(cwd), "--data-dir", str(self.data), "--thread", binding.THREAD)
        url = f"http://127.0.0.1:{self.port}/api/file?"

        def get(index, item="agentMessage", headers=None):
            try:
                return urlopen(Request(f"{url}item={item}&link={index}", headers=headers or {}), timeout=3)
            except HTTPError as exc:
                self.addCleanup(exc.close)
                raise

        for index in [1, 3]:
            with get(index) as r:
                self.assertEqual(r.read().decode(), html)
                self.assertIn("sandbox", r.headers["Content-Security-Policy"])
                self.assertNotIn("allow-same-origin", r.headers["Content-Security-Policy"])
        with get(2) as r:
            self.assertEqual(r.read(), b"abc")
        for index in [0, 4, 5, 6, 7, 8, 9, "1.0", "-1"]:
            with self.assertRaises(HTTPError) as err:
                get(index)
            self.assertEqual(err.exception.code, 404)
        with self.assertRaises(HTTPError):
            get(1, "userMessage")
        with self.assertRaises(HTTPError):
            get(1, headers={"Sec-Fetch-Site":"cross-site"})
        report.unlink()
        with self.assertRaises(HTTPError) as err:
            get(1)
        self.assertIn("原路径", err.exception.read().decode())
