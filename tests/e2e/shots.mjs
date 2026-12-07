import { createRequire } from 'node:module';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');

const EXT = process.cwd();
const CHROME = process.env.HOME + '/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';
const OUT = process.argv[2] || '/tmp/sentinel-shots';
const base = 'http://127.0.0.1:8799';

const ctx = await chromium.launchPersistentContext('/tmp/sentinel-shot-profile', {
  headless: true,
  executablePath: CHROME,
  viewport: { width: 420, height: 760 },
  args: ['--no-sandbox', '--disable-extensions-except=' + EXT, '--load-extension=' + EXT,
    '--host-resolver-rules=MAP doubleclick.net 127.0.0.1,MAP x.doubleclick.net 127.0.0.1']
});
let sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 15000 }).catch(() => null);
const extId = sw ? new URL(sw.url()).host : null;
console.log('ext', extId);

// popup screenshot
if (extId) {
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 420, height: 900 });
  await p.goto(`chrome-extension://${extId}/popup.html`);
  await p.waitForTimeout(800);
  await p.screenshot({ path: path.join(OUT, 'popup.png'), fullPage: true });
  await p.close();
}

// interstitial screenshot: drive the ad redirect
try {
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 900, height: 720 });
  await p.goto(base + '/start');
  await p.evaluate(() => { setTimeout(() => { location.href = 'http://doubleclick.net:8799/ad.html?x=1'; }, 80); });
  await p.waitForURL(/blocked\.html/, { timeout: 6000 }).catch(() => {});
  if (p.url().includes('blocked.html')) {
    await p.waitForTimeout(500);
    await p.screenshot({ path: path.join(OUT, 'interstitial.png') });
  }
  await p.close();
} catch (e) { console.log('interstitial shot failed', e.message); }

await ctx.close();
console.log('done');
