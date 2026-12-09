#!/usr/bin/env python3
"""UI check: an open memo never holds the sidebar, and a deleted memo never leaves its error behind.

The report this guards against (braidlog-staging, 2026-12-09):

    "미분류에서 글 1개 삭제하고 이상한 메시지가 나왔고 그 뒤에 다른 폴더들 눌러도 아무 반응없슴."

Two things were wrong. A delete whose answer was not a 200 left the confirm dialog — and its
full-screen overlay — on top of the workspace, so no sidebar press arrived. And the folder, actor
and tag rows only re-filtered the list under a note that stayed open, so `/memo/:id` (with the
deleted note's error on it) never went away.

What this checks, in a browser against a running workspace:

  1. open a memo, press another folder in the sidebar -> the note closes, that folder's list shows
  2. open a memo, press a tag -> same
  3. open a memo, delete it -> no error pane, no dialog, back on the list, note gone
  4. right after that delete, press a folder -> the list answers (no overlay eating the press)
  5. drag a memo onto the trash zone -> same as 3

Run it against any writable instance (a local `npm run dev:demo` with BRAIDLOG_DEMO_WRITABLE=true,
or staging). It creates and cleans up its own notes; the token needs write access.

    BASE=http://127.0.0.1:8787 TOKEN=<bootstrap token> python3 tests/ui/delete-flow.py

Needs Python Playwright (`pip install playwright && playwright install chromium`).
"""

import json
import os
import sys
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

FOLDER_A = "UI테스트/폴더A"
FOLDER_B = "UI테스트/폴더B"
TAG = "uitest-tag"
NOT_FOUND_TEXT = "삭제되었거나 더 이상 존재하지 않습니다"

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


def note(title: str, folder: str, tags=None) -> str:
    _, created = api("/api/v1/ingest", "POST", {"content": f"# {title}\n\nUI check body.\n", "folder": folder, "tags": tags or []})
    return created["id"]


def main() -> int:
    if not TOKEN:
        print("TOKEN is required (a write token for the instance under test).")
        return 2

    notes = {
        "a": note("UI 확인 A", FOLDER_A, [TAG]),
        "b": note("UI 확인 B", FOLDER_B),
        "c": note("UI 확인 C", ""),
    }
    print("created:", notes)

    def shot(page, name: str) -> None:
        if SHOT_DIR:
            page.screenshot(path=os.path.join(SHOT_DIR, f"{name}.png"))

    def folder_row(page, label: str):
        return page.locator(f'aside button:has(span:text-is("{label}"))').first

    def open_note(page, title: str) -> None:
        page.locator("article").filter(has_text=title).first.click()
        page.wait_for_timeout(900)

    def main_text(page) -> str:
        return page.inner_text("main")

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            page = browser.new_context(viewport={"width": 1440, "height": 900}).new_page()
            page.on("pageerror", lambda e: check("no page error", False, str(e)[:200]))
            page.goto(BASE, wait_until="domcontentloaded")
            page.evaluate("(t) => localStorage.setItem('sn2.token', t)", TOKEN)
            page.reload(wait_until="networkidle")
            page.wait_for_timeout(2000)

            # 1. a folder press leaves the open note
            folder_row(page, "미분류").click()
            page.wait_for_timeout(800)
            open_note(page, "UI 확인 C")
            check("memo opens at /memo/:id", page.url.endswith(f"/memo/{notes['c']}"), page.url)
            folder_row(page, "폴더A").click()
            page.wait_for_timeout(1200)
            check("folder press leaves the note", "/memo/" not in page.url, page.url)
            check("folder list shows its own memo", "UI 확인 A" in main_text(page))
            check("no deleted-note pane after a folder press", NOT_FOUND_TEXT not in main_text(page))
            shot(page, "01-folder-press")

            # 2. a tag press leaves the open note too (the tag rows describe the list on screen, so
            #    the folder holding the tagged memo is the one to be on)
            folder_row(page, "폴더A").click()
            page.wait_for_timeout(900)
            open_note(page, "UI 확인 A")
            page.locator(f'aside button:has(span:text-is("{TAG}"))').first.click()
            page.wait_for_timeout(1200)
            check("tag press leaves the note", "/memo/" not in page.url, page.url)
            check("tag list holds the tagged memo", "UI 확인 A" in main_text(page))

            # 3. deleting a memo from its page returns to the list
            folder_row(page, "미분류").click()
            page.wait_for_timeout(800)
            open_note(page, "UI 확인 C")
            page.get_by_role("button", name="삭제", exact=True).click()
            page.wait_for_timeout(400)
            page.locator('[role="dialog"] button').filter(has_text="삭제").click()
            page.wait_for_timeout(1800)
            check("delete leaves the note address", "/memo/" not in page.url, page.url)
            check("delete shows no missing-note pane", NOT_FOUND_TEXT not in main_text(page))
            check("confirm dialog is gone", page.locator('[role="dialog"]').count() == 0)
            check("deleted memo left the list", "UI 확인 C" not in main_text(page))
            shot(page, "02-after-delete")

            # 4. the press right after a delete still arrives
            folder_row(page, "폴더B").click()
            page.wait_for_timeout(1200)
            check("folder press after a delete answers", "UI 확인 B" in main_text(page))

            # 5. drag-to-trash from the list
            folder_row(page, "폴더B").click()
            page.wait_for_timeout(800)
            page.evaluate(
                """(id) => {
                  const card = [...document.querySelectorAll('article')].find((a) => a.textContent.includes('UI 확인 B'));
                  const zone = [...document.querySelectorAll('div.border-dashed')][0];
                  if (!card || !zone) return false;
                  const dt = new DataTransfer();
                  card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
                  zone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
                  zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
                  return true;
                }""",
                notes["b"],
            )
            page.wait_for_timeout(1800)
            check("drag-to-trash removes the memo", "UI 확인 B" not in main_text(page))
            check("drag-to-trash shows no missing-note pane", NOT_FOUND_TEXT not in main_text(page))
            shot(page, "03-after-drag-trash")

            # 6. the screen from the report itself: a deep link into a memo that is already gone. The
            #    pane says so (honest), and the sidebar still takes the reader out of it.
            gone = note("UI 확인 D", "")
            page.goto(f"{BASE}/memo/{gone}", wait_until="networkidle")
            page.wait_for_timeout(1500)
            api(f"/api/v1/pages/{gone}", "DELETE")
            page.reload(wait_until="networkidle")
            page.wait_for_timeout(1500)
            check("a deleted deep link says the memo is gone", NOT_FOUND_TEXT in main_text(page))
            folder_row(page, "폴더A").click()
            page.wait_for_timeout(1200)
            check("a folder press leaves the missing memo", "/memo/" not in page.url, page.url)
            check("a folder press shows its list", "UI 확인 A" in main_text(page))
            shot(page, "04-missing-memo-then-folder")
            notes["d"] = gone

            browser.close()
    finally:
        for mid in notes.values():
            api(f"/api/v1/pages/{mid}?hard=true", "DELETE")
        print("cleaned up")

    print()
    print(f"{len(failures)} failure(s)" if failures else "all checks passed")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
