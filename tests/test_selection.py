"""Offline drag-selection checks. Run with Python + Playwright Chromium installed."""
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1] / "scripts"
PAGE = "http://localhost/"
TABLE = """| 工作 | 状态 |
| --- | --- |
| GitHub 示例仓库同步 | 已验证 |
| 正式实验一 | 尚未启动 |

服务器工作目录为测试目录。

普通段落，用于检查向上和向下拖选。
"""


def load_fixture(route):
    if route.request.url == PAGE:
        route.fulfill(path=ROOT / "index.html")
    elif route.request.url.startswith(PAGE + "vendor/bridge/"):
        route.fulfill(path=ROOT / route.request.url[len(PAGE):])
    else:
        route.abort()


def run(browser, width, height, scale):
    page = browser.new_page(viewport={"width": width, "height": height}, device_scale_factor=scale)
    page.route("**/*", load_fixture)
    page.add_init_script("window.EventSource = class { addEventListener() {} };")
    page.goto(PAGE)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.evaluate("""text => {
        const box = document.getElementById('timeline');
        box.innerHTML = '<section class="turn"><div class="assistant-box"><div class="markdown">'
          + renderMarkdown(text).repeat(80) + '</div></div></section>';
        const cell = document.querySelectorAll('td')[160];
        const paragraph = cell.closest('.table-wrap').nextElementSibling;
        window.from = document.createRange();
        from.selectNodeContents(cell);
        window.to = document.createRange();
        to.setStart(paragraph.firstChild, 0);
        to.setEnd(paragraph.firstChild, 4);
    }""", TABLE)
    # Wait for the navigation panel's padding transition before measuring text.
    page.evaluate("Promise.all(document.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished)).then(()=>true)")
    mouse = page.mouse
    y = page.evaluate("""() => {
        const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
        return Math.round(innerHeight * .57 - (b.top - a.top));
    }""")

    def start():
        x, sy, room = page.evaluate("""y => {
            getSelection().removeAllRanges();
            const r = from.getBoundingClientRect();
            scrollBy(0, r.top + r.height / 2 - y);
            return [r.left + 1, scrollY, document.documentElement.scrollHeight - innerHeight - scrollY];
        }""", y)
        assert sy > height and room > height
        mouse.move(x, y)
        mouse.down()
        return x, sy

    def delta():
        return page.evaluate("scrollY") - sy

    for fraction in (.57, .74, .90, .96):
        x, sy = start()
        end_x = page.evaluate("to.getBoundingClientRect().right - 1")
        mouse.move(end_x, round(height * fraction), steps=14)
        page.wait_for_timeout(360)
        assert delta() == 0, (fraction, delta())
        mouse.up()
        text = page.evaluate("getSelection().toString()")
        assert "GitHub 示例仓库同步" in text and "服务器工" in text, text[:100]

    for target in (-23, height + 25):
        x, sy = start()
        mouse.move(x + 46, y + 20, steps=3)
        selected = page.evaluate("getSelection().toString()")
        mouse.move(x + 46, target)
        page.wait_for_timeout(300)
        assert delta() == 0 and page.evaluate("getSelection().toString()") == selected
        mouse.up()

    for stop, direction in [("return", 1), ("release", -1), ("blur", 1), ("cancel", -1)]:
        x, sy = start()
        mouse.move(x + 46, height - 3 if direction == 1 else 3, steps=16)
        page.wait_for_timeout(550)
        moved = delta()
        assert 0 < moved * direction < 240, (stop, moved)
        if stop == "return":
            mouse.move(x + 46, y, steps=6)
        elif stop == "release":
            mouse.up()
        elif stop == "blur":
            page.evaluate("window.dispatchEvent(new Event('blur'))")
        else:
            page.evaluate("window.dispatchEvent(new PointerEvent('pointercancel', {isPrimary:true}))")
        after = delta()
        page.wait_for_timeout(250)
        assert delta() == after, (stop, after, delta())
        if stop != "release":
            mouse.up()

    assert not errors, errors
    page.close()
    print(f"PASS {width}x{height} DPR={scale}")


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        try:
            run(browser, 1612, 852, 2)
            run(browser, 1280, 720, 1)
        finally:
            browser.close()
