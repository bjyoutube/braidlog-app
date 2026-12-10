#!/usr/bin/env python3
"""UI checks for the 2026-12-09 batch: long-text typing, the Undo toast, folder counts, Esc layers.

The report behind it:

    "글이 긴거 올리니 랙이ㅜ잇네 그것도 살펴보고 고쳐"

`draft`/`editDraft` used to be state at the `App` root, so every character re-rendered the whole
shell (sidebar tree, 40 cards, modals). The text now lives in `web/src/lib/draft-store.ts`, which
only the textarea subscribes to. This script types into a composer holding a long pasted note and
measures how long a burst of keystrokes takes, then checks the fixes that came with it:

  1. a 12 KB paste followed by typing stays responsive, and the draft is kept (debounced write)
  2. the "실행 취소" button on the delete toast really runs (it used to fall through to the card)
  3. a folder's sidebar number equals the list that pressing it opens (`demo 1` vs 3 notes)
  4. `/viewer-test` names itself in the header, and leaving it restores the list title
  5. one `Esc` closes only the top-most surface

Run it against any writable instance (a local `npm run dev:demo` with BRAIDLOG_DEMO_WRITABLE=true):

    BASE=http://127.0.0.1:8787 TOKEN=<bootstrap token> python3 tests/ui/composer-and-layers.py
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request

os.environ.setdefault(
    "LD_LIBRARY_PATH",
    "/workspace/tmp/browserlibs/usr/lib/x86_64-linux-gnu:/workspace/libs/usr/lib/x86_64-linux-gnu:"
    + os.environ.get("LD_LIBRARY_PATH", ""),
)

from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:8787").rstrip("/")
TOKEN = os.environ.get("TOKEN", "")
SHOT_DIR = os.environ.get("SHOT_DIR", "")
UA = "Mozilla/5.0 (Linux; Android 14) BraidlogUI/1.0"

TOP = "UI체크"
DEEP = "UI체크/하위"
DEEPER = "UI체크/하위/더깊이"

failures: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    print(("PASS " if ok else "FAIL ") + name + (f" — {detail}" if detail else ""))
    if not ok:
        failures.append(name)


def api(path: str, method: str = "GET", body=None):
    req = urllib.request.Request(
        BASE + path,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": "Bearer " + TOKEN, "Content-Type": "application/json", "User-Agent": UA},
    )
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:200]


def note(title: str, folder: str) -> str:
    _, created = api("/api/v1/ingest", "POST", {"content": f"# {title}\n\nUI check body.\n", "folder": folder})
    return created["id"]


def main() -> int:
    if not TOKEN:
        print("TOKEN is required (a write token for the instance under test).")
        return 2

    notes = {
        "top": note("UI체크 상위", TOP),
        "deep": note("UI체크 하위", DEEP),
        "deeper1": note("UI체크 더깊이 하나", DEEPER),
        "deeper2": note("UI체크 더깊이 둘", DEEPER),
        "root": note("UI체크 루트", ""),
        "doomed": note("UI체크 지울것", ""),
    }
    print("created:", notes)

    def shot(page, name: str) -> None:
        if SHOT_DIR:
            page.screenshot(path=os.path.join(SHOT_DIR, f"{name}.png"))

    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda e: errors.append(str(e)[:200]))
        # A note deleted in this session must not be prefetched: its discussion read used to
        # answer 404 in the console when the pointer landed on the card behind the dialog.
        comments_404: list[str] = []
        page.on("response", lambda r: comments_404.append(r.url) if r.status == 404 and "/comments" in r.url else None)
        page.goto(BASE, wait_until="domcontentloaded")
        page.evaluate("(t) => { localStorage.setItem('sn2.token', t); localStorage.removeItem('sn2.composerDraft.v1'); }", TOKEN)
        page.reload(wait_until="networkidle")
        page.wait_for_timeout(2000)

        def folder_row(label: str):
            return page.locator(f'aside button:has(span:text-is("{label}"))').first

        def sidebar_count(label: str) -> int:
            text = folder_row(label).inner_text()
            digits = "".join(ch if ch.isdigit() else " " for ch in text).split()
            return int(digits[-1]) if digits else 0

        def list_total(page) -> int:
            # The feed toolbar prints "<shown> / <total>" — the total is what the server said.
            text = page.locator("main").inner_text()
            for line in text.splitlines():
                if " / " in line and all(part.strip().isdigit() for part in line.split(" / ")[:2]):
                    return int(line.split(" / ")[1].strip())
            return -1

        # 1. A long paste, then typing: still responsive, and the draft survives a reload.
        composer = page.locator("textarea").first
        composer.wait_for(state="visible", timeout=15000)
        long_text = ("긴 글 붙여넣기 확인 라인입니다. " * 500).strip()  # ~12 KB
        page.fill("textarea", long_text)
        page.wait_for_timeout(120)
        # Playwright's own key pacing is ~35 ms per character of CDP round trip, so the timing is
        # taken in the page: each keystroke is a real `input` event, which React flushes
        # synchronously. The composer is compared with the search box, which still holds state at
        # the `App` root and therefore re-renders the whole shell per character.
        def per_char_ms(selector: str, chars: int) -> float:
            return float(page.evaluate(
                """([sel, n]) => {
                    const el = document.querySelector(sel);
                    if (!el) return -1;
                    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
                    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
                    el.focus();
                    const t0 = performance.now();
                    for (let i = 0; i < n; i++) {
                      setter.call(el, el.value + '가');
                      el.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                    return (performance.now() - t0) / n;
                }""",
                [selector, chars],
            ))

        composer_ms = per_char_ms("textarea", 300)
        check("긴 글 컴포저: 키 입력 1자당 4ms 미만", 0 <= composer_ms < 4, f"{composer_ms:.2f}ms/자")
        page.locator('header button[aria-label="검색"]').click()
        page.wait_for_timeout(400)
        search_ms = per_char_ms('input[placeholder="메모 검색..."]', 100)
        page.keyboard.press("Escape")
        page.wait_for_timeout(900)
        check(
            "컴포저 타이핑이 검색창(셸 전체 리렌더)보다 빠르다",
            composer_ms < search_ms,
            f"composer={composer_ms:.2f}ms search={search_ms:.2f}ms",
        )
        start = time.time()
        page.type("textarea", " 타이핑 확인.", delay=0)
        print(f"INFO 실제 키 입력 7자 {int((time.time() - start) * 1000)}ms (Playwright CDP 한 글자당 ~35ms 포함)")
        value_after = page.input_value("textarea")
        check("긴 글 + 타이핑이 모두 입력됐다", len(value_after) > len(long_text), f"{len(value_after)}자")
        # Still a live UI: switching the view re-renders the list, which a frozen page would not.
        page.locator('button[aria-label="갤러리"]').click()
        page.wait_for_timeout(300)
        check("긴 글 상태에서도 화면이 반응한다 (보기 전환)", page.locator('button[aria-label="갤러리"]').get_attribute("aria-pressed") == "true")
        page.locator('button[aria-label="리스트"]').click()
        # The write is debounced (~500 ms), not per keystroke: after a beat it must be on disk.
        page.wait_for_timeout(900)
        page.reload(wait_until="networkidle")
        page.wait_for_timeout(1500)
        restored = page.input_value("textarea")
        check("새로고침해도 초안이 남아 있다 (지연 저장)", restored == value_after, f"{len(restored)}자")
        page.fill("textarea", "")
        page.wait_for_timeout(700)
        shot(page, "01-long-draft")

        # 2. Folder counts: the sidebar number is the list the press opens.
        for label in ("UI체크", "하위", "더깊이", "미분류"):
            row_count = sidebar_count(label)
            folder_row(label).click()
            page.wait_for_timeout(1000)
            total = list_total(page)
            articles = page.locator("main article").count()
            check(
                f"'{label}' 사이드바 숫자 = 목록 건수",
                row_count == total == articles,
                f"sidebar={row_count} total={total} cards={articles}",
            )
        shot(page, "02-folder-counts")

        # 3. Undo on the delete toast is clickable (the wrapper is pointer-events-none).
        folder_row("미분류").click()
        page.wait_for_timeout(900)
        page.locator("article").filter(has_text="UI체크 지울것").first.click()
        page.wait_for_timeout(900)
        page.get_by_role("button", name="삭제", exact=True).click()
        page.wait_for_timeout(500)
        page.locator('[role="dialog"] button').filter(has_text="삭제").click()
        page.wait_for_timeout(900)
        undo = page.get_by_role("button", name="실행 취소")
        check("삭제 토스트에 실행 취소가 보인다", undo.count() == 1)
        undo.click()
        page.wait_for_timeout(1500)
        status, body = api(f"/api/v1/pages/{notes['doomed']}")
        check("실행 취소가 실제로 되살린다", status == 200 and body.get("status") == "normal", f"{status} {body if status != 200 else body.get('status')}")
        check("삭제 토스트가 사라졌다", page.get_by_role("button", name="실행 취소").count() == 0)
        check("삭제 직후 /comments 404가 없다", not comments_404, ", ".join(comments_404[:2]))
        shot(page, "03-undo")

        # 4. The viewer-test route names itself in the header.
        page.get_by_role("button", name="문서 뷰어 테스트", exact=True).click()
        page.wait_for_timeout(1200)
        header = page.locator("header").inner_text()
        check("/viewer-test 헤더가 자기 이름을 보여준다", "문서 뷰어 테스트" in header, header.strip()[:80])
        shot(page, "04-viewer-test")
        folder_row("미분류").click()
        page.wait_for_timeout(900)
        header_after = page.locator("header").inner_text()
        check("뷰어테스트를 떠나면 헤더가 목록 제목으로 돌아온다", "문서 뷰어 테스트" not in header_after, header_after.strip()[:80])

        # 5. One Esc closes only the top-most surface (theme menu over the account menu).
        theme_btn = page.locator('header button[aria-label="테마"]')
        theme_btn.click()
        page.wait_for_timeout(300)
        page.locator("aside button[aria-expanded]").first.click()
        page.wait_for_timeout(400)
        theme_open = theme_btn.get_attribute("aria-expanded")
        menus_open = page.locator('aside [role="menu"]').count()
        check("테마 메뉴와 계정 메뉴를 겹쳐 연다", theme_open == "true" and menus_open == 1, f"theme={theme_open} menus={menus_open}")
        page.keyboard.press("Escape")
        page.wait_for_timeout(400)
        theme_after = theme_btn.get_attribute("aria-expanded")
        menus_after_first = page.locator('aside [role="menu"]').count()
        check("첫 Esc는 맨 위 테마 메뉴만 닫는다", theme_after == "false", f"theme={theme_after}")
        check("계정 메뉴는 그대로 남아 있다", menus_after_first == 1, f"menus={menus_after_first}")
        page.keyboard.press("Escape")
        page.wait_for_timeout(400)
        menus_after_second = page.locator('aside [role="menu"]').count()
        check("두 번째 Esc가 계정 메뉴를 닫는다", menus_after_second == 0, f"menus={menus_after_second}")
        shot(page, "05-esc-layers")

        # 6. A phone drawer: the account menu folds when the drawer is dismissed, and reopening it
        #    does not put the menu back over the note the reader picked.
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_timeout(600)
        page.locator('button[aria-label="메뉴 열기"]').click()
        page.wait_for_timeout(500)
        drawer = page.locator(".stitch-sidebar").last
        drawer.locator("button[aria-expanded]").first.click()
        page.wait_for_timeout(400)
        drawer_menu_open = drawer.locator('[role="menu"]').count()
        # One Esc closes the menu, the second closes the drawer (only the top-most surface each time).
        page.keyboard.press("Escape")
        page.wait_for_timeout(400)
        drawer_menu_after_esc = drawer.locator('[role="menu"]').count()
        page.keyboard.press("Escape")
        page.wait_for_timeout(600)
        drawer_gone = page.locator(".stitch-sidebar").count()
        page.locator('button[aria-label="메뉴 열기"]').click()
        page.wait_for_timeout(700)
        drawer_again = page.locator(".stitch-sidebar").last
        drawer_menu_after = drawer_again.locator('[role="menu"]').count()
        check("드로어 계정 메뉴가 열린다", drawer_menu_open == 1, f"menus={drawer_menu_open}")
        check("첫 Esc가 드로어의 계정 메뉴만 닫는다", drawer_menu_after_esc == 0, f"menus={drawer_menu_after_esc}")
        check("두 번째 Esc가 드로어를 닫는다", drawer_gone == 0, f"sidebars={drawer_gone}")
        check("드로어를 다시 열면 계정 메뉴가 접혀 있다", drawer_menu_after == 0, f"menus={drawer_menu_after}")
        shot(page, "06-mobile-drawer")
        page.locator('button[aria-label="메뉴 닫기"]').first.click()
        page.wait_for_timeout(500)
        page.set_viewport_size({"width": 1440, "height": 900})
        page.wait_for_timeout(600)

        # 7. A lazy chunk that cannot arrive shows the sentence and a retry, not a blank screen.
        #    A fresh page keeps this honest: elsewhere in this run the chunk may already be warm.
        # Its own context (the HTTP cache is per context) and with the service worker blocked:
        # Playwright cannot intercept a request a service worker answers.
        broken = browser.new_context(viewport={"width": 1440, "height": 900}, service_workers="block").new_page()
        aborted: list[str] = []
        broken.on("requestfailed", lambda r: aborted.append(r.url) if "StatsView" in r.url else None)
        broken.route("**/assets/StatsView-*.js", lambda route: route.abort())
        broken.goto(BASE, wait_until="domcontentloaded")
        broken.evaluate("(t) => localStorage.setItem('sn2.token', t)", TOKEN)
        broken.reload(wait_until="networkidle")
        broken.wait_for_timeout(2500)
        broken.get_by_role("button", name="에이전트별 바이트 통계").click()
        broken.wait_for_timeout(2000)
        main_text = broken.locator("main").inner_text()
        check(
            "청크 로딩 실패 시 재시도 화면이 뜬다 (빈 화면 아님)",
            "다시 시도" in main_text and "불러오지 못했습니다" in main_text,
            (main_text[:70].replace("\n", " ") + f" · aborted={len(aborted)}"),
        )
        if SHOT_DIR:
            broken.screenshot(path=os.path.join(SHOT_DIR, "07-chunk-failure.png"))
        broken.close()

        check("페이지 오류가 없다", not errors, "; ".join(errors[:3]))
        browser.close()

    for mid in notes.values():
        api(f"/api/v1/pages/{mid}?hard=true", "DELETE")
    print("cleaned up")
    print()
    print(f"{len(failures)} failure(s)" if failures else "all checks passed")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
