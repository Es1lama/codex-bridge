"""Offline Chromium regression tests for the desktop and paired-phone UIs."""
import json
from pathlib import Path
import subprocess

from playwright.sync_api import sync_playwright
import test_thread_binding as binding


class MonitorTest(binding.BridgeFixture):
    def setUp(self):
        super().setUp()
        self.data.mkdir(parents=True)
        report = self.root / "讨论稿 (v2) & 记录.html"
        report.write_text('<meta charset="utf-8"><details><summary>查看细节</summary>报告</details>'
                          '<script>document.title = self.origin</script>')
        self.state = {
            "threadId": binding.THREAD, "instanceName": "bridge-demo",
            "status": "ready", "model": "demo", "effort": "high",
            "turns": [{"id":"one", "prompt":"整理笔记", "status":"completed",
                       "sender":"User (Web UI) -> bridge-demo", "items":[
                {"id":"item", "type":"agentMessage", "status":"completed",
                 "text":f"\n[外链](https://example.com/a_(b)) [文档](<{report}>)\n"
                        "`[code](abc.md)` [危险](javascript:alert(1))\n\n"
                        "|A|B|C|D|E|\n|---|---|---|---|---|\n|1|2|3|4|5|\n\n"
                        + "长文本 " * 150}
            ]}]
        }
        (self.data / "turns.json").write_text(json.dumps(self.state["turns"]))
        self.start("--thread", binding.THREAD)
        self.url = f"http://127.0.0.1:{self.port}"
        pw = sync_playwright().start()
        self.addCleanup(pw.stop)
        browser = pw.chromium.launch()
        self.addCleanup(browser.close)
        self.page = browser.new_page(viewport={"width":1280, "height":800})
        self.page.set_default_timeout(5000)
        self.errors = []
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))

    def test_preview_and_layout(self):
        page = self.page
        page.goto(self.url)
        link = page.get_by_role("link", name="文档")
        with page.expect_popup() as popup:
            link.click()
        doc = popup.value
        doc.wait_for_load_state()
        self.assertEqual(doc.title(), "null", doc.locator("body").inner_text()[:150])
        doc.locator("summary").click()
        self.assertTrue(doc.locator("details[open]").is_visible())
        doc.close()
        self.assertEqual(page.locator(".markdown a").count(), 2)
        self.assertEqual(page.locator(".markdown a").first.get_attribute("href"), "https://example.com/a_(b)")
        page.fill("#directInput", "保留的草稿")
        page.click("#btnAppearance")
        for theme in ["soft","green","peach","night","cat","race","doll","witch"]:
            page.click(f'#themes [data-theme="{theme}"]')
            self.assertEqual(page.locator("html").get_attribute("data-theme"), theme)
        page.click("#viewScene")
        page.wait_for_function("document.querySelector('#artwork img').naturalWidth > 1000")
        page.keyboard.press("Escape")
        page.locator("#fontSize").press("ArrowRight")
        page.locator("#lineWidth").press("ArrowLeft")
        page.locator("#leading").press("ArrowUp")
        page.click("#appearance .primary")
        self.assertEqual(page.input_value("#directInput"), "保留的草稿")
        page.locator("#navGrip").press("ArrowRight")
        page.locator("#inputGrip").press("ArrowUp")
        page.click("#btnMore")
        page.click("#btnRaw")
        page.locator("#rawGrip").press("ArrowLeft")
        page.reload()
        page.wait_for_selector(".reply-file")
        self.assertEqual(page.locator("html").get_attribute("data-theme"), "witch")
        self.assertEqual(page.locator(".markdown").evaluate("x=>getComputedStyle(x).fontSize"), "17px")
        for sel,size in [("#navPane",316),("#rawPane",376)]:
            self.assertEqual(page.locator(sel).bounding_box()["width"], size)
        self.assertEqual(page.locator("#directInput").bounding_box()["height"], 60)
        for width, height in [(1600,900),(1024,768),(980,668),(820,400),(390,844),(320,568)]:
            page.set_viewport_size({"width":width, "height":height})
            page.evaluate("new Promise(r => requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))")
            page.wait_for_function(f"document.querySelector('#navPane').classList.contains('hidden') === {str(width<980).lower()}")
            self.assertTrue(page.evaluate("""() => ['#topHeader','.controls','.main-pane','#timeline','.input-wrap'].every(s=>{
                const el=document.querySelector(s); return el.scrollWidth<=el.clientWidth+1})"""), width)
            self.assertGreater(page.locator("#directInput").bounding_box()["width"], 145)
            if width >= 980:
                self.assertGreaterEqual(page.locator("#timeline").bounding_box()["width"], 460)
        page.click("#btnNav")
        self.assertTrue(page.is_visible("#navPane"))
        page.click("#btnMore")
        page.click("#btnRaw")
        self.assertTrue(page.is_visible("#rawPane"))
        self.assertFalse(page.is_visible("#navPane"))
        page.keyboard.press("Escape")
        self.assertFalse(page.is_visible("#rawPane"))
        page.fill("#directInput", "文字\n" * 80)
        self.assertLess(page.locator("#directInput").bounding_box()["height"], 220)
        self.assertFalse(self.errors, self.errors)

    def test_live_reply_replaces_existing_turn_and_keeps_links(self):
        page = self.page
        page.goto(self.url)
        page.wait_for_selector(".reply-file")
        page.evaluate("""() => {
            const turn = appState.turns[0];
            const item = turn.items[0];
            turn.status = item.status = "running";
            item.text = "正在编写";
            renderTimeline();
            item.text = "已完成 [新报告](<outputs/报告 (2).html>)";
            patchItemInPlace(item);
            turn.status = item.status = "completed";
            renderTimeline();
        }""")
        self.assertEqual(page.locator(".turn").count(), 1)
        self.assertEqual(page.locator(".reply-file").inner_text(), "新报告")
        self.assertEqual(page.locator(".turn-status").inner_text(), "已完成")
        self.assertFalse(self.errors, self.errors)

    def test_phone(self):
        page = self.page
        page.set_viewport_size({"width":375,"height":700})
        html = subprocess.check_output(["node", "--input-type=module", "-e",
            "import {monitor} from './phone-monitor.mjs'; process.stdout.write(monitor('test'))"],
            cwd=Path(__file__).resolve().parents[1] / "scripts")
        page.add_init_script("localStorage.setItem('bridge.phone.v2','fixture')")
        page.route("**/monitor", lambda r: r.fulfill(content_type="text/html", body=html))
        page.route("**/check", lambda r: r.fulfill(json={"names":["demo", "second"], "expires":9999999999999}))
        page.route("**/events", lambda r: r.fulfill(content_type="text/event-stream",
            body="event: snapshot\ndata: "+json.dumps(self.state)+"\n\n"))
        page.goto(self.url + "/monitor")
        page.wait_for_selector(".copy-path")
        self.assertFalse(page.is_visible(".reply-file"))
        page.fill("#directInput","草稿一")
        page.locator("#rooms button").last.click()
        self.assertEqual(page.input_value("#directInput"), "")
        page.locator("#rooms button").first.click()
        self.assertEqual(page.input_value("#directInput"), "草稿一")
        page.click("#btnMore")
        self.assertTrue(page.is_visible("#logout"))
        self.assertFalse(page.is_visible("#cfgPicker"))
        self.assertFalse(self.errors, self.errors)
