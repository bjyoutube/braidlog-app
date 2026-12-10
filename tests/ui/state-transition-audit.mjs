#!/usr/bin/env node
/**
 * Braidlog state-transition / dead-click audit (Korean demo UI).
 *
 * Integrated from Rina2's state-transition matrix draft (2026-12-09) and updated for the
 * current UI:
 *   - the folder root row is `미분류` (folder.uncategorized), no longer `폴더 없음`
 *     (`폴더 없음` is now only a caption in the graph view);
 *   - the stats screen is a main-column view, not a `role="dialog"`: pressing its sidebar
 *     row changes <main>, and one Esc returns to the list — the audit checks that instead
 *     of a dialog opening/closing;
 *   - `/viewer-test` names itself in the header (viewer.testTitle), and leaving it restores
 *     the list title;
 *   - the sidebar stats label and the screen heading are one string across locales
 *     (nav.stats === stats.title), so the audit clicks that label by name.
 *
 * It also carries two checks that guard live reports:
 *   - `pinned beyond page 1`: the 고정됨 scope is a server filter, so its denominator is the
 *     pin count and a pin older than the first page still appears (writable loopback only);
 *   - `edit autosize`: a short note's editor is short and a 31 KB note's editor opens at its
 *     full height with no inner scrollbar (writable loopback only).
 *
 * Install Playwright in the environment that runs this file. Defaults to the local
 * writable demo; the write flow refuses non-loopback/read-only targets.
 *
 *   BRAIDLOG_DEMO_WRITABLE=true BRAIDLOG_TOKEN=dev-token-change-me \
 *     AUDIT_SHOT_DIR=/workspace/downloads/braidlog-audit \
 *     node tests/ui/state-transition-audit.mjs
 *
 * Optional: BRAIDLOG_BASE_URL, BRAIDLOG_TOKEN, BROWSER_EXECUTABLE_PATH, AUDIT_WAIT_MS,
 * AUDIT_VIEWPORTS (e.g. `1280` or `390,1280`), AUDIT_PHASES (`matrix,detail,count,overlay,pinned,edit,insight`),
 * PLAYWRIGHT_MODULE.
 */
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { mkdirSync } = await import('node:fs');

const BASE = (process.env.BRAIDLOG_BASE_URL || 'http://127.0.0.1:19473').replace(/\/$/, '');
const TOKEN = process.env.BRAIDLOG_TOKEN || 'dev-token-change-me';
const WRITES_REQUESTED = process.env.BRAIDLOG_DEMO_WRITABLE === 'true';
const SHOT_DIR = process.env.AUDIT_SHOT_DIR || '';
const u = new URL(BASE);
const LOOPBACK = ['127.0.0.1', 'localhost', '::1'].includes(u.hostname);
const WAIT = Number(process.env.AUDIT_WAIT_MS || 180);
const STATS_LABEL = '에이전트별 바이트 통계';
const VIEWER_LABEL = '문서 뷰어 테스트';
const FOLDER_ROOT_LABEL = '미분류';
const report = { base: BASE, viewports: [], detail: [], counts: [], overlays: [], pinned: [], editAutosize: [], insight: [], consoleErrors: [], pageErrors: [], httpErrors: [], networkFailures: [], skipped: [] };
const auth = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };

if (SHOT_DIR) mkdirSync(SHOT_DIR, { recursive: true });
function fail(message) { throw new Error(message); }
function safeText(s) { return (s || '').replace(/\s+/g, ' ').trim(); }
function capture(page, phase) {
  page.on('console', m => { if (m.type() === 'error') report.consoleErrors.push({ phase, text: m.text() }); });
  page.on('pageerror', e => report.pageErrors.push({ phase, text: e.message }));
  page.on('requestfailed', r => report.networkFailures.push({ phase, url: r.url(), error: r.failure()?.errorText || 'request failed' }));
  page.on('response', r => { if (r.status() >= 400) report.httpErrors.push({ phase, status: r.status(), url: r.url() }); });
}
async function api(path, options = {}) {
  const r = await fetch(`${BASE}${path}`, { ...options, headers: { ...auth, ...(options.headers || {}) } });
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body };
}
async function waitUi(page) { await page.locator('main').waitFor({ state: 'visible', timeout: 8000 }); await page.waitForTimeout(WAIT); }
async function visibleAside(page, mobile) {
  if (mobile) {
    // The drawer is its own fixed panel (a div), not the desktop <aside>: press the header
    // button until the panel is on screen, then use that panel.
    const panel = page.locator('div.fixed.inset-0.z-50 .stitch-sidebar');
    if (await panel.count() === 0) {
      await page.locator('header button[aria-label="메뉴 열기"]').click({ force: true, timeout: 4000 });
    }
    await panel.last().waitFor({ state: 'visible', timeout: 3000 });
    return panel.last();
  }
  return page.locator('aside:visible').last();
}
async function section(aside, heading) {
  const sections = aside.locator('div.mt-3.flex.shrink-0.flex-col');
  // Sidebar summary also uses “에이전트” and “태그”; select the actual lower
  // filter sections instead of matching those summary labels.
  const index = heading === '폴더' ? 0 : heading === '에이전트' ? 1 : 2;
  const el = sections.nth(index);
  // A scope with no tag/actor rows draws no section at all. That is an absent control, not a
  // slow one — waiting seconds for it made the detail pass take minutes.
  if (await el.count() === 0) throw new MissingControl(heading);
  await el.waitFor({ state: 'visible', timeout: 3000 });
  return el;
}
class MissingControl extends Error {}
async function clickAction(page, action, mobile) {
  const aside = await visibleAside(page, mobile);
  const click = async (locator) => {
    // A control this scope does not draw (a tag with no notes under 고정됨, an empty folder) is
    // not a dead click: it is absent by design, and waiting seconds for it would only slow the
    // matrix down. Report it as unavailable instead.
    if (await locator.count() === 0) throw new MissingControl(action.name || action.path || action.id);
    await locator.first().click({ timeout: 2500 });
  };
  if (action.kind === 'link') {
    // The viewer-test row is a button that pushes the route (it used to be a plain <a>).
    await click(aside.getByRole('button', { name: VIEWER_LABEL, exact: true }));
  } else if (action.kind === 'scope') {
    await click(aside.getByRole('button', { name: action.name, exact: true }));
  } else if (action.kind === 'stats') {
    await click(aside.getByRole('button', { name: STATS_LABEL, exact: true }));
  } else if (action.kind === 'folder-root') {
    const s = await section(aside, '폴더');
    await click(s.getByRole('button', { name: FOLDER_ROOT_LABEL, exact: true }));
  } else if (action.kind === 'folder') {
    const s = await section(aside, '폴더');
    const leaf = action.path.split('/').at(-1);
    await click(s.getByRole('button').filter({ hasText: new RegExp(`^${leaf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\d*$`) }));
  } else if (action.kind === 'actor') {
    const s = await section(aside, '에이전트');
    await click(s.getByRole('button').filter({ hasText: action.name }));
  } else if (action.kind === 'tag') {
    const s = await section(aside, '태그');
    await click(s.getByRole('button').filter({ hasText: new RegExp(`^${action.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\d*$`) }));
  }
  await page.waitForTimeout(WAIT);
}
/** The screen name in the title strip: the header's own title span (not the note title). */
async function headerTitle(page) {
  return safeText(await page.locator('header').innerText().catch(() => ''));
}
async function getActions(page, mobile = false) {
  const aside = await visibleAside(page, mobile);
  const folders = await api('/api/v1/folders');
  const tags = await api('/api/v1/tags');
  await aside.locator('.mt-3.flex.shrink-0.flex-col').nth(2).waitFor({ state: 'visible', timeout: 5000 });
  const folderRows = Array.isArray(folders.body?.items) ? folders.body.items : [];
  const folderPaths = Array.isArray(folders.body?.paths) ? folders.body.paths : folderRows.map(x => x.folder);
  const tagRows = Array.isArray(tags.body?.items) ? tags.body.items : [];
  let actors = [];
  try {
    actors = await (await section(aside, '에이전트')).getByRole('button').allTextContents();
  } catch {
    // No actor filter on this workspace: the matrix simply has no actor targets.
  }
  const actorNames = [...new Set(actors.map(x => safeText(x).replace(/^🤖\s*/, '')).filter(x => x && x !== '전체'))];
  const base = [
    { id: 'all', kind: 'scope', name: '전체 메모' },
    { id: 'pinned', kind: 'scope', name: '고정됨' },
    { id: 'archived', kind: 'scope', name: '보관함' },
    { id: 'activity', kind: 'scope', name: '활동' },
    { id: 'graph', kind: 'scope', name: '그래프' },
    { id: 'stats', kind: 'stats', name: STATS_LABEL },
    { id: 'viewer', kind: 'link', name: VIEWER_LABEL },
  ];
  return {
    screens: base,
    filters: [
      { id: 'folder-root', kind: 'folder-root', name: FOLDER_ROOT_LABEL },
      ...folderPaths.filter(Boolean).map(path => ({ id: `folder:${path}`, kind: 'folder', path, name: path })),
      ...actorNames.map(name => ({ id: `actor:${name}`, kind: 'actor', name })),
      ...tagRows.map(x => ({ id: `tag:${x.tag}`, kind: 'tag', name: x.tag })),
    ],
  };
}
async function matrixForViewport(viewport) {
  const mobile = viewport.width < 500;
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(4000);
  capture(page, `matrix-${viewport.width}x${viewport.height}`);
  await page.addInitScript(token => localStorage.setItem('sn2.token', token), TOKEN);
  await page.goto(`${BASE}/`); await waitUi(page);
  const { screens, filters } = await getActions(page, mobile);
  const onlySources = (process.env.AUDIT_SOURCES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const regularSources = onlySources.length ? screens.filter((s) => onlySources.includes(s.id)) : screens;
  const targetScope = (process.env.AUDIT_TARGETS ?? 'both').trim();
  const targets = targetScope === 'screens' ? screens : targetScope === 'filters' ? filters : [...screens, ...filters];
  const result = { viewport, targets: targets.length, transitions: 0, unchanged: [], unavailable: [], errors: [], statsSource: [], viewerHeader: null };
  for (const source of regularSources) {
    const sourceAt = Date.now();
    await page.goto(`${BASE}/`); await waitUi(page);
    await clickAction(page, source, mobile);
    if (source.id === 'stats') {
      // A screen, not a dialog: its heading is in <main>, no overlay exists, and Esc returns
      // to the list the reader came from.
      const statsHeading = await page.locator('main h2').filter({ hasText: STATS_LABEL }).count();
      const dialogs = await page.getByRole('dialog').count();
      await page.keyboard.press('Escape'); await page.waitForTimeout(WAIT);
      const afterEsc = await page.locator('main h2').filter({ hasText: STATS_LABEL }).count();
      result.statsSource.push({ openAsMain: statsHeading > 0, dialogOpened: dialogs > 0, escReturnedToList: afterEsc === 0 });
      // Restore the stats screen as this source's state for the matrix below.
      await clickAction(page, source, mobile);
    }
    if (source.id === 'viewer') {
      const header = await headerTitle(page);
      result.viewerHeader = { titledOnRoute: header.includes(VIEWER_LABEL), leftTitle: null };
    }
    for (const target of targets) {
      if (target.id === source.id) continue;
      // From the viewer route, sidebar controls are deliberately tested as real clicks.
      const beforeUrl = new URL(page.url()).pathname;
      const beforeMain = safeText(await page.locator('main').innerText().catch(() => ''));
      const beforeDialogs = await page.getByRole('dialog').count();
      try {
        await clickAction(page, target, mobile);
        if (target.id === 'stats') await page.waitForTimeout(WAIT);
        const afterUrl = new URL(page.url()).pathname;
        const afterMain = safeText(await page.locator('main').innerText().catch(() => ''));
        const afterDialogs = await page.getByRole('dialog').count();
        const changed = beforeUrl !== afterUrl || beforeMain !== afterMain || beforeDialogs !== afterDialogs;
        result.transitions++;
        if (!changed) result.unchanged.push({ from: source.id, to: target.id, path: afterUrl, mainPrefix: afterMain.slice(0, 100) });
        if (source.id === 'viewer' && result.viewerHeader && result.viewerHeader.leftTitle === null) {
          const header = await headerTitle(page);
          result.viewerHeader.leftTitle = !header.includes(VIEWER_LABEL);
        }
      } catch (e) {
        if (e instanceof MissingControl) result.unavailable.push({ from: source.id, to: target.id, control: String(e.message) });
        else result.errors.push({ from: source.id, to: target.id, error: String(e).slice(0, 240) });
      }
      // Reset to the source state for the next pair.
      try {
        if (source.id === 'viewer') {
          await page.goto(`${BASE}/viewer-test`); await waitUi(page);
        } else if (new URL(page.url()).pathname === '/viewer-test') {
          await page.goto(`${BASE}/`); await waitUi(page); await clickAction(page, source, mobile);
        } else {
          await clickAction(page, source, mobile);
        }
      } catch (e) { result.errors.push({ reset: source.id, after: target.id, error: String(e).slice(0, 200) }); }
    }
    console.error(`[audit] matrix ${viewport.width}x${viewport.height} source ${source.id} done (${Date.now() - sourceAt}ms)`);
  }
  report.viewports.push(result);
  await browser.close();
}

async function detailTransitionAudit() {
  const b = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  p.setDefaultTimeout(4000); await p.addInitScript(token => localStorage.setItem('sn2.token', token), TOKEN);
  capture(p, 'detail-transitions');
  await p.goto(`${BASE}/`); await waitUi(p);
  const q = await api('/api/v1/query?limit=100');
  const item = q.body?.items?.[0];
  if (!item) { report.skipped.push('detail transitions: no active note available'); await b.close(); return; }
  const { screens, filters } = await getActions(p);
  const actions = [...screens.filter(x => !['stats', 'viewer'].includes(x.id)), ...filters];
  for (const action of actions) {
    await p.goto(`${BASE}/memo/${item.id}`); await waitUi(p);
    try {
      await clickAction(p, action, false);
      const path = new URL(p.url()).pathname;
      const stillDetail = path.startsWith('/memo/') || (await p.locator('[data-sn2="detail-pane"]').count()) > 0;
      report.detail.push({ step: 'detail-sidebar-transition', target: action.id, path, detailStillOpen: stillDetail, expectedClosed: true });
    } catch (e) { report.detail.push({ step: 'detail-sidebar-transition', target: action.id, error: String(e).slice(0, 200) }); }
  }
  await b.close();
}

async function overlayAudit() {
  const b = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  p.setDefaultTimeout(4000); await p.addInitScript(token => localStorage.setItem('sn2.token', token), TOKEN);
  capture(p, 'overlays-and-crud');
  await p.goto(`${BASE}/`); await waitUi(p);
  const record = async (name, before, after, note = '') => report.overlays.push({ name, before, after, note });
  const scrollState = async () => p.evaluate(() => {
    const main = document.querySelector('main');
    return { bodyOverflow: getComputedStyle(document.body).overflow, documentOverflow: getComputedStyle(document.documentElement).overflow,
      mainScrollTop: main?.scrollTop ?? null, mainClientHeight: main?.clientHeight ?? null, mainScrollHeight: main?.scrollHeight ?? null,
      mainScrollable: Boolean(main && main.scrollHeight > main.clientHeight) };
  });
  const step = (name) => console.error(`[audit] overlay: ${name}`);
  step('search');
  // Search input + Escape close.
  await p.getByRole('button', { name: '검색', exact: true }).click(); await p.waitForTimeout(60);
  const searchBefore = await p.locator('main input').count(); await p.keyboard.press('Escape'); await p.waitForTimeout(60);
  await record('search/Escape', searchBefore, await p.locator('main input').count());
  await p.getByRole('button', { name: '검색', exact: true }).click(); await p.waitForTimeout(50);
  const searchOpen = await p.locator('main input').count(); await p.locator('header button[aria-pressed="true"]').click(); await p.waitForTimeout(50);
  await record('search/header-close-X', searchOpen, await p.locator('main input').count());
  step('password');
  // Password settings dialog: never submit/change credentials in an audit.
  const account = p.locator('aside').getByRole('button').first(); await account.click();
  await p.getByRole('button', { name: '비밀번호 변경', exact: true }).click(); await p.waitForTimeout(60);
  const pw = p.getByRole('dialog'); const pwBefore = await pw.count();
  const scrollBefore = await scrollState(); await p.mouse.move(4, 400); await p.mouse.wheel(0, 500); await p.waitForTimeout(50);
  const scrollDuring = await scrollState();
  report.overlays.push({ name: 'password-modal/underlay-scroll', before: scrollBefore, after: scrollDuring,
    note: scrollBefore.mainScrollable ? `underlyingMainUnchanged=${scrollBefore.mainScrollTop === scrollDuring.mainScrollTop}` : 'main does not overflow; scroll lock inconclusive' });
  await p.keyboard.press('Escape'); await p.waitForTimeout(60);
  await p.keyboard.press('Tab');
  const pwAfterEsc = await pw.count(); const focusAfterTab = await p.evaluate(() => ({ tag: document.activeElement?.tagName, text: document.activeElement?.textContent?.trim() }));
  if (pwAfterEsc) await p.locator('div[data-fade]').filter({ has: pw }).click({ position: { x: 4, y: 4 } }).catch(() => {});
  await p.waitForTimeout(60); await record('password-settings/Escape+Tab+backdrop', pwBefore, pwAfterEsc, `focus-after-Tab=${JSON.stringify(focusAfterTab)}; backdropClosed=${await pw.count() === 0}`);
  if (!(await pw.count())) {
    await account.click(); await p.getByRole('button', { name: '비밀번호 변경', exact: true }).click(); await p.waitForTimeout(50);
    const pwXBefore = await pw.count(); await pw.getByRole('button', { name: /닫기|Close/ }).click(); await p.waitForTimeout(50);
    await record('password-settings/X', pwXBefore, await pw.count());
  }
  step('import');
  // Import dialog: open using account menu; Escape should close.
  const importButton = p.getByRole('button', { name: '마크다운 가져오기', exact: true });
  if (!(await importButton.isVisible().catch(() => false))) await account.click();
  await importButton.click(); await p.waitForTimeout(50);
  const importBefore = await p.getByRole('dialog').count(); await p.keyboard.press('Escape'); await p.waitForTimeout(50);
  await record('import/Escape', importBefore, await p.getByRole('dialog').count());
  for (const method of ['X', 'backdrop']) {
    if (!(await importButton.isVisible().catch(() => false))) await account.click();
    await importButton.click(); await p.waitForTimeout(50);
    const importDialog = p.getByRole('dialog'); const n = await importDialog.count();
    if (method === 'X') await importDialog.getByRole('button', { name: /닫기|Close/ }).click();
    else await importDialog.click({ position: { x: 4, y: 4 } });
    await p.waitForTimeout(50); await record(`import/${method}`, n, await importDialog.count());
  }
  const importClosed = await p.getByRole('dialog').count() === 0;
  if (importClosed) {
    await clickAction(p, { kind: 'scope', name: '그래프' }, false);
    await record('underlying-click-after-import', 'graph unavailable', new URL(p.url()).pathname, safeText(await p.locator('main').innerText()).slice(0, 90));
    await clickAction(p, { kind: 'scope', name: '전체 메모' }, false);
  }
  step('mobile');
  // Mobile drawer: Escape behavior, backdrop close, then a real sidebar selection.
  const mobile = await b.newPage({ viewport: { width: 390, height: 844 } });
  mobile.setDefaultTimeout(4000); await mobile.addInitScript(token => localStorage.setItem('sn2.token', token), TOKEN);
  capture(mobile, 'mobile-drawer'); await mobile.goto(`${BASE}/`); await waitUi(mobile);
  await mobile.getByRole('button', { name: '메뉴 열기' }).click({ force: true }); await mobile.waitForTimeout(80);
  const drawer = mobile.locator('div.fixed.inset-0.z-50.flex'); const drawerBefore = await drawer.count();
  await mobile.keyboard.press('Escape'); await mobile.waitForTimeout(60);
  const drawerAfterEsc = await drawer.count();
  if (drawerAfterEsc) await mobile.locator('div.fixed.inset-0.z-50 > div.fixed.inset-0').first().click({ position: { x: 370, y: 400 } });
  await mobile.waitForTimeout(80);
  await record('mobile-drawer/Escape+backdrop', drawerBefore, drawerAfterEsc, `backdropClosed=${await drawer.count() === 0}`);
  await mobile.getByRole('button', { name: '메뉴 열기' }).click({ force: true });
  await clickAction(mobile, { kind: 'scope', name: '그래프' }, true);
  await record('mobile-drawer/navigation', 'drawer open', `${new URL(mobile.url()).pathname}; ${safeText(await mobile.locator('main').innerText()).slice(0, 90)}`, `drawerClosed=${await drawer.count() === 0}`);
  await mobile.close();
  step('login');
  // Login view is inspected in a clean context; no credentials are typed and no form is submitted.
  const login = await b.newPage({ viewport: { width: 390, height: 844 } }); login.setDefaultTimeout(4000);
  capture(login, 'login-form'); await login.goto(`${BASE}/`);
  await login.locator('#login-username').waitFor({ state: 'visible', timeout: 6000 });
  await login.locator('#login-username').focus(); await login.keyboard.press('Tab');
  await record('login-form/tab-focus', 'username', await login.evaluate(() => (document.activeElement && (document.activeElement.getAttribute('id') || document.activeElement.tagName)) || 'none'), 'credentials not entered; form not submitted');
  await login.close();
  // Share/lightbox require a fixture note only in local writable mode.
  step('fixture');
  if (WRITES_REQUESTED && LOOPBACK) {
    const title = 'Overlay fixture ' + Date.now();
    await p.locator('main textarea:visible').first().fill(`# ${title}\n\n![Overlay audit](/logo.png)`);
    await p.getByRole('button', { name: '메모 저장', exact: true }).click(); await p.waitForTimeout(280);
    const q = await api('/api/v1/query?limit=100'); const item = q.body.items?.find(x => x.title === title);
    if (item) {
      await p.locator('article.stitch-card').filter({ hasText: title }).click(); await p.waitForTimeout(200);
      await p.getByRole('button', { name: '공유', exact: true }).click(); await p.waitForTimeout(120);
      let dlg = p.getByRole('dialog'); let n = await dlg.count(); await p.keyboard.press('Escape'); await p.waitForTimeout(60);
      await record('share/Escape', n, await dlg.count());
      if (await dlg.count()) await dlg.getByRole('button', { name: /닫기|Close/ }).click();
      await p.getByRole('button', { name: '공유', exact: true }).click(); await p.waitForTimeout(80);
      dlg = p.getByRole('dialog'); n = await dlg.count(); await dlg.getByRole('button', { name: /닫기|Close/ }).click(); await p.waitForTimeout(50);
      await record('share/X', n, await dlg.count());
      await p.getByRole('button', { name: '공유', exact: true }).click(); await p.waitForTimeout(80);
      dlg = p.getByRole('dialog'); n = await dlg.count(); await dlg.click({ position: { x: 4, y: 4 } }); await p.waitForTimeout(50);
      await record('share/backdrop', n, await dlg.count());
      const img = p.locator('main img[alt="Overlay audit"]'); await img.click(); await p.waitForTimeout(60);
      dlg = p.getByRole('dialog'); n = await dlg.count(); await p.keyboard.press('Escape'); await p.waitForTimeout(60);
      await record('lightbox/Escape', n, await dlg.count());
      await img.click(); await p.waitForTimeout(50); dlg = p.getByRole('dialog'); n = await dlg.count();
      await dlg.getByRole('button').click(); await p.waitForTimeout(50); await record('lightbox/X', n, await dlg.count());
      await img.click(); await p.waitForTimeout(50); dlg = p.getByRole('dialog'); n = await dlg.count();
      await dlg.click({ position: { x: 4, y: 4 } }); await p.waitForTimeout(50); await record('lightbox/backdrop', n, await dlg.count());
      step('crud');
      // Exercise create -> open -> edit -> delete-to-trash -> restore.
      await p.getByRole('button', { name: '수정', exact: true }).click();
      const edit = p.locator('main textarea:visible').first(); await edit.fill((await edit.inputValue()) + '\n\nE2E real edit');
      await p.getByRole('button', { name: '수정 저장', exact: true }).click(); await p.waitForTimeout(250);
      const updated = await api(`/api/v1/pages/${item.id}`);
      report.detail.push({ step: 'create-open-edit', saved: updated.body?.content_md?.includes('E2E real edit') === true, id: item.id });
      await p.getByRole('button', { name: '삭제', exact: true }).click();
      const confirm = p.locator('div[data-fade]').filter({ hasText: '이 메모를 휴지통으로 옮길까요?' });
      await confirm.getByRole('button', { name: '삭제', exact: true }).click(); await p.waitForTimeout(250);
      report.detail.push({ step: 'delete-return', path: new URL(p.url()).pathname, detailClosed: (await p.locator('[data-sn2="detail-pane"]').count()) === 0 });
      await clickAction(p, { kind: 'folder', path: 'demo' }, false);
      report.detail.push({ step: 'post-delete-folder-click', path: new URL(p.url()).pathname, mainPrefix: safeText(await p.locator('main').innerText()).slice(0, 90) });
      await clickAction(p, { kind: 'scope', name: '전체 메모' }, false);
      await p.locator('aside').getByRole('button').first().click(); await p.getByRole('button', { name: '휴지통', exact: true }).click();
      dlg = p.getByRole('dialog'); await dlg.getByRole('button', { name: '복원', exact: true }).click(); await p.waitForTimeout(250);
      const afterRestore = await api('/api/v1/query?limit=100');
      report.detail.push({ step: 'restore', present: afterRestore.body.items?.some(x => x.id === item.id) === true });
      // Purge only the fixture created above; never target existing notes.
      const purge = await api(`/api/v1/pages/${item.id}?hard=true`, { method: 'DELETE' });
      report.detail.push({ step: 'cleanup-own-fixture', status: purge.status });
    }
  } else report.skipped.push('share/lightbox/CRUD overlay fixture: set BRAIDLOG_DEMO_WRITABLE=true on a loopback writable demo only');
  await b.close();
}

async function countAudit() {
  const b = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } }); await p.addInitScript(token => localStorage.setItem('sn2.token', token), TOKEN);
  capture(p, 'count-audit');
  await p.goto(`${BASE}/`); await waitUi(p);
  const aside = p.locator('aside:visible').last();
  const folders = await api('/api/v1/folders'); const tags = await api('/api/v1/tags');
  const workspace = await api('/api/v1/query?limit=100');
  const summaryCount = Number(await aside.locator('.grid.grid-cols-3 span').first().innerText().catch(() => 'NaN'));
  report.counts.push({ type: 'sidebar-workspace-summary', displayed: summaryCount, apiTotal: workspace.body?.total, matches: summaryCount === Number(workspace.body?.total) });
  await section(aside, '폴더'); await section(aside, '에이전트'); await section(aside, '태그');
  for (const name of ['전체 메모', '고정됨', '보관함']) {
    await clickAction(p, { kind: 'scope', name }, false); await p.waitForTimeout(WAIT);
    const main = safeText(await p.locator('main').innerText());
    const displayedPair = main.match(/(\d+)\s*\/\s*(\d+)/)?.slice(1) || null;
    const renderedCards = await p.locator('main article.stitch-card').count();
    report.counts.push({ type: 'scope', name, renderedCards, displayedPair, firstDisplayedMatchesCards: displayedPair ? Number(displayedPair[0]) === renderedCards : null });
  }
  await clickAction(p, { kind: 'scope', name: '전체 메모' }, false);
  for (const f of (folders.body?.items || [])) {
    const leaf = f.folder.split('/').at(-1) || FOLDER_ROOT_LABEL;
    const s = await section(aside, '폴더');
    await s.getByRole('button').filter({ hasText: new RegExp(`^${leaf}\\s*\\d*$`) }).first().click(); await p.waitForTimeout(WAIT);
    const actual = await p.locator('main article.stitch-card').count(); const main = safeText(await p.locator('main').innerText());
    const displayed = main.match(/(\d+)\s*\/\s*(\d+)/);
    report.counts.push({ type: 'folder', name: f.folder, sidebarCount: f.count, apiArchived: f.archived, renderedCards: actual, displayedPair: displayed?.slice(1) || null, matchSidebar: actual === f.count });
    await p.locator('aside:visible').last().getByRole('button', { name: '전체 메모', exact: true }).click(); await p.waitForTimeout(WAIT);
  }
  for (const t of (tags.body?.items || [])) {
    const s = await section(p.locator('aside:visible').last(), '태그');
    await s.getByRole('button').filter({ hasText: new RegExp(`^${t.tag.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}\\s*\\d*$`) }).first().click(); await p.waitForTimeout(WAIT);
    const actual = await p.locator('main article.stitch-card').count();
    report.counts.push({ type: 'tag', name: t.tag, sidebarCount: t.count, renderedCards: actual, matchSidebar: actual === t.count });
    await p.locator('aside:visible').last().getByRole('button', { name: '전체 메모', exact: true }).click(); await p.waitForTimeout(WAIT);
  }
  const totalMain = safeText(await p.locator('main').innerText());
  report.counts.push({ type: 'all', renderedCards: await p.locator('main article.stitch-card').count(), displayedPair: totalMain.match(/(\d+)\s*\/\s*(\d+)/)?.slice(1) || null });
  await b.close();
}

/** 고정됨 must be the server's pin list: exact denominator, and pins past the first page still show. */
async function pinnedScopeAudit() {
  if (!(WRITES_REQUESTED && LOOPBACK)) { report.skipped.push('pinned beyond page 1: writable loopback demo only'); return; }
  const b = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  p.setDefaultTimeout(4000); await p.addInitScript(token => localStorage.setItem('sn2.token', token), TOKEN);
  capture(p, 'pinned-scope');
  const created = [];
  try {
    const prefix = `E2E pinned ${Date.now()} `;
    for (let i = 0; i < 42; i++) {
      const r = await api('/api/v1/ingest', { method: 'POST', body: JSON.stringify({ content: `# ${prefix}${i}\n\nbody ${i}` }) });
      if (r.body?.id) created.push(r.body.id);
    }
    // The two oldest fixtures sit past a 40-row first page once 42 newer notes exist, so a
    // client-side filter of page 1 would never show them.
    for (const id of created.slice(0, 2)) await api(`/api/v1/pages/${id}/pin`, { method: 'POST' });
    const direct = await api('/api/v1/query?pinned=1&limit=100');
    const apiTotal = Number(direct.body?.total ?? NaN);
    await p.goto(`${BASE}/`); await waitUi(p);
    await clickAction(p, { kind: 'scope', name: '고정됨' }, false); await p.waitForTimeout(WAIT);
    const main = safeText(await p.locator('main').innerText());
    const pair = main.match(/(\d+)\s*\/\s*(\d+)/)?.slice(1) || null;
    const cards = await p.locator('main article.stitch-card').count();
    const ok = Boolean(pair) && Number(pair[0]) === apiTotal && Number(pair[1]) === apiTotal && cards === apiTotal && apiTotal >= 3;
    report.pinned.push({ step: 'pinned-beyond-page-1', fixtures: created.length, apiTotal, displayedPair: pair, renderedCards: cards, ok });
    if (SHOT_DIR) await p.screenshot({ path: `${SHOT_DIR}/pinned-scope.png` });
  } finally {
    // Close the page first: its prefetch would otherwise ask for a fixture the audit is deleting
    // (a pair of 404s that are the audit's own race, not the app's).
    await b.close();
    for (const id of created) await api(`/api/v1/pages/${id}?hard=true`, { method: 'DELETE' });
  }
}

/** A short note opens a short editor; a 31 KB note opens tall, with no inner scrollbar. */
async function editAutosizeAudit() {
  if (!(WRITES_REQUESTED && LOOPBACK)) { report.skipped.push('edit autosize: writable loopback demo only'); return; }
  const b = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  p.setDefaultTimeout(4000); await p.addInitScript(token => localStorage.setItem('sn2.token', token), TOKEN);
  capture(p, 'edit-autosize');
  const created = [];
  const measure = async () => {
    const textarea = p.locator('main textarea:visible').first();
    return textarea.evaluate(el => ({
      height: Math.round(el.getBoundingClientRect().height),
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      overflowY: getComputedStyle(el).overflowY,
      chars: el.value.length,
    }));
  };
  try {
    const stamp = Date.now();
    const shortTitle = `E2E short ${stamp}`;
    const longTitle = `E2E long ${stamp}`;
    // ~31 KB: the length the user reported opening into a 280 px box.
    const longBody = Array.from({ length: 720 }, (_, i) => `- ${i + 1}번째 줄: Braidlog 편집 높이 자동 조정을 확인하는 문장입니다. 길면 길게 떠야 합니다.`).join('\n');
    for (const [title, body] of [[shortTitle, '한 줄짜리 짧은 메모입니다.'], [longTitle, longBody]]) {
      const r = await api('/api/v1/ingest', { method: 'POST', body: JSON.stringify({ content: `# ${title}\n\n${body}` }) });
      if (r.body?.id) created.push({ id: r.body.id, title, short: title === shortTitle });
    }
    for (const note of created) {
      await p.goto(`${BASE}/memo/${note.id}`); await waitUi(p);
      await p.getByRole('button', { name: '수정', exact: true }).click(); await p.waitForTimeout(320);
      const m = await measure();
      const typingBefore = m.height;
      await p.locator('main textarea:visible').first().click();
      await p.keyboard.type(' 추가 줄', { delay: 8 });
      await p.waitForTimeout(320);
      const after = await measure();
      const ok = m.scrollHeight <= m.clientHeight + 2 && m.overflowY === 'hidden' && after.height >= typingBefore - 2 &&
        (note.short ? m.height >= 130 && m.height <= 340 : m.height > 2000 && m.chars > 30000);
      report.editAutosize.push({ step: 'edit-height', title: note.title, chars: m.chars, height: m.height, scrollHeight: m.scrollHeight, clientHeight: m.clientHeight, overflowY: m.overflowY, afterTypingHeight: after.height, ok });
      if (SHOT_DIR) await p.screenshot({ path: `${SHOT_DIR}/edit-${note.short ? 'short' : 'long'}.png` });
    }
  } finally {
    await b.close();
    for (const note of created) await api(`/api/v1/pages/${note.id}?hard=true`, { method: 'DELETE' });
  }
}

/** AI insight: generated, stored, and still on screen after leaving and reopening the note. */
async function insightPersistenceAudit() {
  if (!(WRITES_REQUESTED && LOOPBACK)) { report.skipped.push('insight persistence: writable loopback demo only'); return; }
  const b = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  p.setDefaultTimeout(4000); await p.addInitScript(token => localStorage.setItem('sn2.token', token), TOKEN);
  capture(p, 'insight-persistence');
  let noteId = null;
  try {
    const title = `E2E insight ${Date.now()}`;
    const sentences = Array.from({ length: 12 }, (_, i) => `문장 ${i + 1}: 인사이트가 문장 경계에서 끝나고 저장되는지 확인하는 문장입니다.`);
    const created = await api('/api/v1/ingest', {
      method: 'POST',
      body: JSON.stringify({ content: `# ${title}\n\n## 심각도 요약\n\n${sentences.join(' ')}\n\n## 확인된 결함\n\n- 첫 번째 결함` }),
    });
    noteId = created.body?.id;
    if (!noteId) throw new Error('fixture note was not created');
    await p.goto(`${BASE}/`); await waitUi(p);
    await p.locator('article.stitch-card').filter({ hasText: title }).first().click(); await p.waitForTimeout(600);
    if (!(new URL(p.url()).pathname.startsWith("/memo/"))) await p.goto(`${BASE}/memo/${noteId}`);
    await waitUi(p);
    await p.getByRole('button', { name: '인사이트 생성', exact: true }).click();
    await p.waitForTimeout(1200);
    const afterGenerate = safeText(await p.locator('main').innerText());
    const stored = await api(`/api/v1/pages/${noteId}`);
    const storedSummary = String(stored.body?.insight_md ?? '');
    const bodyLine = storedSummary.split('\n').find((line) => line && !line.startsWith('#') && !line.startsWith('*(')) ?? '';
    const snippet = bodyLine.slice(0, 40);
    const cleanBoundary = /[.!?。！？…]$/.test(bodyLine);
    // Leave to the list and come back to the same note: the cached body must already carry the
    // insight, and the revalidated ETag must not answer 304 for a note whose insight changed.
    // A history back keeps the workspace (and its caches) alive, exactly like the sidebar press
    // the user reported.
    await p.goBack(); await waitUi(p); await p.waitForTimeout(300);
    await p.locator('article.stitch-card').filter({ hasText: title }).first().click(); await p.waitForTimeout(900);
    const afterReopen = safeText(await p.locator('main').innerText());
    await p.reload(); await waitUi(p);
    const afterReload = safeText(await p.locator('main').innerText());
    const ok = Boolean(storedSummary) && cleanBoundary && afterGenerate.includes('AI 인사이트') && afterGenerate.includes(snippet) &&
      afterReopen.includes('AI 인사이트') && afterReopen.includes(snippet) &&
      afterReload.includes('AI 인사이트') && afterReload.includes(snippet);
    report.insight.push({ step: 'insight-persistence', summaryChars: storedSummary.length, cleanBoundary, storedChars: Boolean(storedSummary), visibleAfterGenerate: afterGenerate.includes(snippet), visibleAfterReopen: afterReopen.includes(snippet), visibleAfterReload: afterReload.includes(snippet), ok });
    if (SHOT_DIR) await p.screenshot({ path: `${SHOT_DIR}/insight-after-reopen.png`, fullPage: false });
  } finally {
    await b.close();
    if (noteId) await api(`/api/v1/pages/${noteId}?hard=true`, { method: 'DELETE' });
  }
}

async function main() {
  const health = await api('/api/v1/health');
  if (health.status !== 200) fail(`health check failed: HTTP ${health.status}`);
  const readOnly = Boolean(health.body?.read_only_demo);
  report.health = { status: health.status, read_only_demo: readOnly, build_sha: health.body?.build_sha };
  if (WRITES_REQUESTED && (!LOOPBACK || readOnly)) fail('Write flow refused: target must be a loopback local demo whose /health read_only_demo is false.');
  // A full matrix is long; the runner can split one audit across invocations (the fixtures each
  // phase creates are cleaned up in its own `finally`).
  const only = (process.env.AUDIT_PHASES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const wants = (phase) => only.length === 0 || only.includes(phase);
  const widths = (process.env.AUDIT_VIEWPORTS ?? '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
  const viewports = widths.length
    ? widths.map((w) => (w < 500 ? { width: w, height: 844 } : { width: w, height: 800 }))
    : [{ width: 1280, height: 800 }, { width: 390, height: 844 }];
  for (const viewport of viewports) { const at = Date.now(); await matrixForViewport(viewport); console.error(`[audit] matrix ${viewport.width}x${viewport.height} done in ${Date.now() - at}ms`); }
  const phaseErrors = [];
  const phase = async (name, run) => {
    if (!wants(name)) return;
    const at = Date.now();
    try {
      await run();
      console.error(`[audit] ${name} done in ${Date.now() - at}ms`);
    } catch (e) {
      // One absent control must not hide the rest of the audit: record the phase and go on.
      phaseErrors.push({ phase: name, error: String(e).slice(0, 300) });
      console.error(`[audit] ${name} FAILED after ${Date.now() - at}ms: ${String(e).slice(0, 200)}`);
    }
  };
  await phase('detail', detailTransitionAudit);
  await phase('count', countAudit);
  await phase('overlay', overlayAudit);
  await phase('pinned', pinnedScopeAudit);
  await phase('edit', editAutosizeAudit);
  await phase('insight', insightPersistenceAudit);
  if (WRITES_REQUESTED && (!LOOPBACK || readOnly)) report.skipped.push('CRUD/pinned/edit: safety guard refused non-local/read-only target');
  const unchanged = report.viewports.reduce((n, v) => n + v.unchanged.length, 0);
  const transitionErrors = report.viewports.reduce((n, v) => n + v.errors.length, 0);
  const pinsOk = report.pinned.every((r) => r.ok) && report.editAutosize.every((r) => r.ok) && report.insight.every((r) => r.ok);
  if (phaseErrors.length) report.phaseErrors = phaseErrors;
  report.summary = {
    transitions: report.viewports.reduce((n, v) => n + v.transitions, 0),
    unchanged,
    transitionErrors,
    detailErrors: report.detail.filter((d) => d.error).length,
    detailStillOpen: report.detail.filter((d) => d.step === 'detail-sidebar-transition' && d.detailStillOpen).length,
    consoleErrors: report.consoleErrors.length,
    pageErrors: report.pageErrors.length,
    httpErrors: report.httpErrors.length,
    pinnedAndEditOk: pinsOk,
  };
  console.log(JSON.stringify(report, null, 2));
  const bad = unchanged > 0 || transitionErrors > 0 || report.pageErrors.length > 0 || report.consoleErrors.length > 0 || !pinsOk;
  if (bad) process.exitCode = 1;
}
main().catch(e => { console.error(JSON.stringify({ fatal: String(e), report }, null, 2)); process.exitCode = 1; });
