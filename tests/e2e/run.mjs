/**
 * Sentinel — E2E suite (real Chromium via Playwright).
 *
 *   node tests/e2e/run.mjs
 *
 * Loads the unpacked extension into a persistent Chromium profile and drives real
 * pages on the local test server to verify every guard layer, focusing on the
 * failure modes reported for v3.
 */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const PW_CANDIDATES = [
  process.env.PW_MODULE,
  path.resolve(process.cwd(), 'node_modules/playwright-core'),
  path.resolve(process.cwd(), 'node_modules/playwright'),
  '/tmp/opencode/cg-tools/node_modules/playwright',
  '/tmp/opencode/cg-tools/node_modules/playwright-core'
].filter(Boolean);
let chromium = null;
let lastErr = null;
for (const candidate of PW_CANDIDATES) {
  try { ({ chromium } = require(candidate)); break; } catch (e) { lastErr = e; }
}
if (!chromium) {
  console.error('Could not load Playwright.\nTried:\n  ' + PW_CANDIDATES.join('\n  ') + '\n' + (lastErr && lastErr.message));
  process.exit(2);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(__dirname, '..', '..');
const BASE = 'http://127.0.0.1:8799';
const EXT_HOST = 'localhost:8799';
const PROFILE = '/tmp/opencode/sentinel-pw-profile';
const CHROME = process.env.CG_CHROME || (process.env.HOME + '/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');

const results = [];
function check(name, cond, extra) {
  results.push({ name, ok: !!cond, extra: extra || '' });
  console.log((cond ? '  \u2713 ' : '  \u2717 ') + name + (cond ? '' : '   -> ' + (extra || 'FAILED')));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

check('guard-core mirror is in sync', fs.readFileSync(path.join(EXT, 'guard-core.js'), 'utf8') === fs.readFileSync(path.join(EXT, 'guard-core.isolated.js'), 'utf8'));

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(BASE + '/'); if (r.ok) return true; } catch (e) {}
    await sleep(150);
  }
  return false;
}

/* ---- test server ---- */
let serverProc = null;
if (!(await waitForServer())) {
  serverProc = spawn('node', [path.join(__dirname, 'server.mjs')], { stdio: 'ignore', detached: true });
  if (!(await waitForServer())) { console.error('test server did not start'); process.exit(2); }
}

/* ---- browser ---- */
fs.rmSync(PROFILE, { recursive: true, force: true });
const launchOptions = {
  headless: true,
  executablePath: fs.existsSync(CHROME) ? CHROME : undefined,
  channel: fs.existsSync(CHROME) ? undefined : (process.env.CG_CHANNEL || 'chromium'),
  args: [
    '--no-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=DialMediaRouteProvider',
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--host-resolver-rules=MAP doubleclick.net 127.0.0.1,MAP ads.example.net 127.0.0.1,MAP x.doubleclick.net 127.0.0.1,MAP cf-gate.example.net 127.0.0.1'
  ].filter(Boolean)
};
const context = await chromium.launchPersistentContext(PROFILE, launchOptions);

let sw = context.serviceWorkers()[0];
if (!sw) {
  try { sw = await context.waitForEvent('serviceworker', { timeout: 20000 }); } catch (e) { sw = null; }
}
check('extension service worker started', !!sw, sw ? sw.url() : 'no service worker (extension not loaded?)');
if (!sw) { await finish(1); }
const extId = new URL(sw.url()).host;
console.log('  · extension id: ' + extId);

/* helper extension page for runtime messaging */
const helper = await context.newPage();
await helper.goto(`chrome-extension://${extId}/popup.html`).catch(() => {});
const send = (msg) => helper.evaluate((m) => new Promise((res) => chrome.runtime.sendMessage(m, res)), msg);
const getState = () => send({ type: 'get-state' });

/* ---- helpers ---- */
async function newStartPage(query = '') {
  const p = await context.newPage();
  await p.goto(BASE + '/start' + query, { waitUntil: 'domcontentloaded' });
  return p;
}
async function swEval(fn, arg) { return sw.evaluate(fn, arg); }

/* ------------------------------------------------------------------ */
console.log('\n1) injection');
{
  const p = await newStartPage();
  const info = await p.evaluate(() => ({ guard: window.__npGuardMain === true, core: typeof window.SentinelCore }));
  check('MAIN-world guard injected', info.guard && info.core === 'object', JSON.stringify(info));
  await p.close();
}

console.log('\n2) same-origin link is allowed');
{
  const p = await newStartPage();
  await p.click('#samlink');
  await p.waitForURL(/marker=same/, { timeout: 5000 }).catch(() => {});
  check('same-origin click navigated', /marker=same/.test(p.url()), p.url());
  await p.close();
}

console.log('\n3) external link asks and does not navigate');
{
  const p = await newStartPage();
  await p.click('#extlink');
  const cardShown = await p.locator('.np-card').first().isVisible({ timeout: 3000 }).catch(() => false);
  check('approval card appears for external click', cardShown);
  check('page did not navigate yet', p.url().includes('/start'), p.url());
  await p.locator('.np-btn.allow').first().click();
  await p.waitForURL(/marker=click/, { timeout: 6000 }).catch(() => {});
  check('allow-once performs the navigation', /marker=click/.test(p.url()), p.url());
  await p.close();
}

console.log('\n4) external link can be blocked');
{
  const p = await newStartPage();
  await p.click('#extlink');
  await p.locator('.np-card').first().waitFor({ state: 'visible', timeout: 3000 });
  await p.locator('.np-btn.block').first().click();
  await sleep(700);
  check('block keeps the page put', p.url().includes('/start'), p.url());
  await p.close();
}

console.log('\n5) a multi-hop gateway link resolves to its ad destination and blocks');
{
  const p = await newStartPage();
  await p.evaluate(() => { window.__popupCount = 0; });
  const before = context.pages().length;
  await p.click('#chainlink');
  await sleep(1200);
  const newTab = context.pages().length > before;
  const stillHere = p.url().includes('/start');
  check('chained ad gateway opened no tab and kept the page', newTab === false && stillHere, 'newTab=' + newTab + ' url=' + p.url());
  await p.close();
}

console.log('\n5b) an OAuth redirect_uri is never mistaken for a wrapper');
{
  const p = await newStartPage();
  const info = await p.evaluate(() => {
    const C = window.SentinelCore;
    const oauth = 'https://accounts.google.com/o/oauth2/auth?redirect_uri=' + encodeURIComponent('https://app.example.com/callback');
    const dest = C.effectiveDestination(oauth, location.href);
    return { unwrapped: dest.unwrapped, cls: C.classifyTarget(oauth, {}, location.href).action };
  });
  check('redirect_uri is not unwrapped', info.unwrapped === false, JSON.stringify(info));
  await p.close();
}

console.log('\n6) advertising pop-up is blocked with a notice');
{
  const p = await newStartPage();
  const before = context.pages().length;
  await p.click('#popbtn');
  await sleep(700);
  const after = context.pages().length;
  const toast = await p.locator('.np-toast').first().isVisible().catch(() => false);
  check('window.open created no new tab', after === before, `before=${before} after=${after}`);
  check('a notice toast is shown', toast);
  await p.close();
}

console.log('\n6b) same-site pop-up is allowed (GitHub profile-editor case)');
{
  const p = await newStartPage();
  const before = context.pages().length;
  await p.click('#samepopbtn');
  await p.waitForEvent('page', { timeout: 4000 }).catch(() => {});
  await sleep(400);
  check('same-site pop-up opened a new tab', context.pages().length > before, `before=${before} after=${context.pages().length}`);
  await p.close();
}

console.log('\n6c) gesture-driven cross-site pop-up is allowed');
{
  const p = await newStartPage();
  const before = context.pages().length;
  await p.click('#gesturepopbtn');
  await p.waitForEvent('page', { timeout: 4000 }).catch(() => {});
  await sleep(400);
  check('approved cross-site pop-up opened a new tab', context.pages().length > before, `before=${before} after=${context.pages().length}`);
  await p.close();
}

console.log('\n6d) automatic (no-gesture) cross-site pop-up is blocked');
{
  const p = await newStartPage();
  const before = context.pages().length;
  // The extension's own popup page is open in `helper`; count real content pages only.
  await p.evaluate(() => { window.open('http://evil.example.net/pop', '_blank'); }).catch(() => {});
  await sleep(800);
  const evilOpen = context.pages().some((pg) => /evil\.example\.net/.test(pg.url()));
  check('automatic pop-up created no evil tab', evilOpen === false, 'pages=' + context.pages().map((pg) => pg.url()).join(' , '));
  await p.close();
}

console.log('\n7) programmatic redirect to an ad host is stopped');
{
  const p = await newStartPage();
  const adUrl = `http://doubleclick.net:8799/ad.html?marker=realad`;
  await p.evaluate((u) => { setTimeout(() => { location.href = u; }, 60); }, adUrl).catch(() => {});
  await sleep(1500);
  const stopped = p.url().includes('blocked.html') || p.url().includes('/start');
  check('ad redirect was stopped (interstitial or returned)', stopped, p.url());
  if (p.url().includes('blocked.html')) {
    const shown = await p.locator('#toBox').textContent().catch(() => '');
    check('interstitial names the blocked destination', (shown || '').indexOf('doubleclick.net') !== -1, shown);
    await p.click('#backBtn');
    await p.waitForURL(/127\.0\.0\.1:8799\/start/, { timeout: 6000 }).catch(() => {});
    check('back button returns to the origin page', p.url().includes('127.0.0.1:8799/start'), p.url());
  } else {
    // The in-page handshake returned us here and raised a prompt.
    const card = await p.locator('.np-card').first().isVisible().catch(() => false);
    check('in-page handshake raised a prompt', card, p.url());
  }
  await p.close();
}

console.log('\n8) meta refresh is neutralised');
{
  const p = await newStartPage('?vector=metarefresh&target=' + encodeURIComponent(`http://${EXT_HOST}/final.html?marker=meta`));
  await sleep(1000);
  const stillHere = p.url().includes('/start');
  const card = await p.locator('.np-card').first().isVisible().catch(() => false);
  check('meta refresh did not navigate', stillHere, p.url());
  check('meta refresh produced a prompt', card);
  await p.close();
}

console.log('\n9) form.submit() to an external host is stopped');
{
  const p = await newStartPage();
  await p.click('#formbtn');
  await sleep(900);
  check('form did not navigate', p.url().includes('/start'), p.url());
  const notice = await p.locator('.np-toast, .np-card').first().isVisible().catch(() => false);
  check('form block raised a notice', notice);
  await p.close();
}

console.log('\n10) full-screen ad overlay click is neutralised');
{
  const p = await context.newPage();
  await p.goto(BASE + '/start?overlay=1', { waitUntil: 'domcontentloaded' });
  await p.mouse.click(200, 300);
  await sleep(400);
  const toast = await p.locator('.np-toast').first().isVisible().catch(() => false);
  check('overlay click blocked with notice', toast);
  await p.close();
}

console.log('\n11) service worker state & DNR');
{
  const enabled = await swEval(async () => await chrome.declarativeNetRequest.getEnabledRulesets());
  check('static ruleset is enabled', Array.isArray(enabled) && enabled.indexOf('ad_resources') !== -1, JSON.stringify(enabled));
  const state = await getState();
  check('stats recorded pop-ups', (state.stats.popups || 0) > 0, JSON.stringify(state.stats));
  check('blocked log has entries', (state.blockedLog || []).length > 0, JSON.stringify((state.blockedLog || []).slice(0, 2)));
}

console.log('\n11b) default mode is the precise "smart" mode');
{
  const st = await getState();
  check('default navigation mode is smart', st.settings.navGuardMode === 'smart', String(st.settings.navGuardMode));
}

console.log('\n12) THE V3 BUG: an approved ad-host navigation is not re-blocked');
{
  const st = await getState();
  await send({ type: 'set-settings', settings: Object.assign({}, st.settings, { navGuardMode: 'smart' }) });

  // Drive the interstitial for an ad host, approve it, and confirm the tab lands.
  const p = await newStartPage();
  const adUrl = `http://doubleclick.net:8799/ad.html?marker=approved`;
  await p.evaluate((u) => { setTimeout(() => { location.href = u; }, 60); }, adUrl).catch(() => {});
  await p.waitForURL(/blocked\.html/, { timeout: 6000 }).catch(() => {});
  const onInterstitial = p.url().includes('blocked.html');
  check('interstitial appeared for the ad host', onInterstitial, p.url());
  if (onInterstitial) {
    await p.click('#openBtn');
    await p.waitForURL(/ad\.html/, { timeout: 6000 }).catch(() => {});
    check('approval lands on the ad destination (no re-block)', p.url().indexOf('ad.html') !== -1, p.url());
  }
  await p.close();
}

console.log('\n13) a button that ships you to an ad host right after a click is caught');
{
  const p = await newStartPage();
  const before = context.pages().length;
  await p.click('#hijackbtn');
  await sleep(1200);
  const newTab = context.pages().length > before;
  const toast = await p.locator('.np-toast').first().isVisible().catch(() => false);
  check('click-hijack pop-up was stopped (no tab, a notice shown)', newTab === false && toast, 'newTab=' + newTab + ' toast=' + toast);
  await p.close();
}

console.log('\n14) declarativeNetRequest blocks ad resources');
{
  const p = await newStartPage();
  const dnr = await p.evaluate(async () => {
    try { await fetch('http://doubleclick.net:8799/ad.html'); return 'allowed'; }
    catch (e) { return 'blocked'; }
  });
  check('ad XHR is blocked at the network layer', dnr === 'blocked', dnr);
  await p.close();

  const matches = await swEval(async () => {
    const probe = (url) => new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      try {
        chrome.declarativeNetRequest.testMatchOutcome({ url: url, type: 'xmlhttprequest', method: 'get' }, (r) => {
          finish(Boolean(r && r.matchedRules && r.matchedRules.length));
        });
      } catch (e) { finish('error:' + (e && e.message)); }
      setTimeout(() => finish('timeout'), 2000);
    });
    return {
      pagead: await probe('https://www.youtube.com/pagead/x'),
      stats: await probe('https://www.youtube.com/api/stats/ads?x=1'),
      adSeg: await probe('https://rr1.googlevideo.com/videoplayback?foo=1&adformat=1'),
      plainSeg: await probe('https://rr1.googlevideo.com/videoplayback?foo=1'),
      normal: await probe('https://example.com/')
    };
  });
  check('YouTube pagead matches a blocking rule', matches.pagead === true, JSON.stringify(matches));
  check('YouTube ad-stats matches a blocking rule', matches.stats === true, JSON.stringify(matches));
  check('ad video segment (adformat=) matches a blocking rule', matches.adSeg === true, JSON.stringify(matches));
  check('plain video segment does NOT match', matches.plainSeg === false, JSON.stringify(matches));
  check('ordinary sites do NOT match', matches.normal === false, JSON.stringify(matches));
}

console.log('\n15) target=_blank external link is tamed');
{
  const p = await newStartPage();
  const before = context.pages().length;
  await p.click('#blanklink');
  await sleep(500);
  const card = await p.locator('.np-card').first().isVisible().catch(() => false);
  check('blank external link prompts for approval', card);
  check('blank external link opened no new tab', context.pages().length === before);
  await p.close();
}

console.log('\n16) a legitimate server redirect lands in smart mode');
{
  const p = await newStartPage();
  await p.evaluate(() => { location.href = 'http://127.0.0.1:8799/redirect302'; }).catch(() => {});
  await sleep(1500);
  const landed = /marker=server302/.test(p.url()) || (await p.locator('.np-card').first().isVisible().catch(() => false));
  check('SECOND V3 BUG FIXED: an automatic redirect raises a prompt or lands, never silently blocks', landed, p.url());
  await p.close();
}

console.log('\n17) popup renders without errors');
{
  const errors = [];
  const p = await context.newPage();
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await p.goto(`chrome-extension://${extId}/popup.html`).catch(() => {});
  await sleep(600);
  const hasMode = await p.locator('#modeGrid .mode').count().catch(() => 0);
  const title = await p.locator('h1').first().textContent().catch(() => '');
  check('popup renders the mode grid', hasMode >= 4, 'mode buttons=' + hasMode);
  check('popup shows the Sentinel title', /سنتینل/.test(title || ''), title);
  check('popup has no console errors', errors.length === 0, errors.join(' | '));
  await p.close();
}

console.log('\n18) turning the shield off takes effect live (no reload)');
{
  const st0 = await getState();
  await send({ type: 'set-settings', settings: Object.assign({}, st0.settings, { enabled: true, guardExternalClicks: true, navGuardMode: 'smart' }) });
  await sleep(400);

  const p = await newStartPage();
  await sleep(600);
  await p.click('#extlink');
  const cardOn = await p.locator('.np-card').first().isVisible({ timeout: 2500 }).catch(() => false);
  check('while ON an external click prompts', cardOn);
  await p.locator('.np-btn.block').first().click().catch(() => {});
  await sleep(300);

  // Flip the master switch off through the same path the popup uses.
  await send({ type: 'set-settings', settings: Object.assign({}, st0.settings, { enabled: false }) });
  await sleep(700);

  const dyn = await swEval(async () => (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id));
  check('dynamic DNR rules are cleared while OFF', dyn.length === 0, JSON.stringify(dyn));

  const openNative = await p.evaluate(() => /\[native code\]/.test(String(window.open)));
  check('window.open was restored in the open tab while OFF', openNative);

  await p.click('#extlink');
  await p.waitForURL(/marker=click/, { timeout: 5000 }).catch(() => {});
  check('external click now navigates while OFF (no reload)', /marker=click/.test(p.url()), p.url());
  await p.close();

  await send({ type: 'set-settings', settings: Object.assign({}, st0.settings, { enabled: true }) });
  await sleep(300);
}

console.log('\n19) a Cloudflare "verify you are human" flow is never silently swallowed');
{
  const st1 = await getState();
  await send({ type: 'set-settings', settings: Object.assign({}, st1.settings, { enabled: true, navGuardMode: 'smart' }) });
  await sleep(300);

  const p = await context.newPage();
  await p.goto(BASE + '/cf', { waitUntil: 'domcontentloaded' }).catch(() => {});
  await p.waitForURL(/marker=cf/, { timeout: 9000 }).catch(() => {});
  check('the challenge flow reaches the real destination', /marker=cf/.test(p.url()), p.url());
  check('no interstitial swallowed the challenge', !p.url().includes('blocked.html'), p.url());
  await p.close();
}

console.log('\n20) a settings write from another context reaches the worker live');
{
  const st2 = await getState();
  const want = st2.settings.askBeforeRedirect === false;
  const flipped = Object.assign({}, st2.settings, { askBeforeRedirect: want });
  await helper.evaluate((s) => new Promise((res) => chrome.storage.local.set({ settings: s }, res)), flipped);
  await sleep(700);
  const after = await getState();
  check('worker picked up the storage change', after.settings.askBeforeRedirect === want, 'want ' + want + ' got ' + after.settings.askBeforeRedirect);
  await send({ type: 'set-settings', settings: Object.assign({}, st2.settings) });
  await sleep(200);
}

await finish(0);

async function finish(code) {
  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed');
  if (failed.length) {
    console.log('FAILED:');
    failed.forEach((f) => console.log('  - ' + f.name + ' (' + f.extra + ')'));
  }
  try { await context.close(); } catch (e) {}
  if (serverProc) { try { process.kill(-serverProc.pid); } catch (e) {} }
  process.exit(code || (failed.length ? 1 : 0));
}
