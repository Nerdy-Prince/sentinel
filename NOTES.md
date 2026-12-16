# Sentinel — Engineering Notes (for future me)

Anti-redirect & ad shield (MV3 extension). Rebuilt from scratch as v4.
Formerly "Comic Guard / ضد ریدایرکت کامیک".

## Layout
- `guard-core.js` — the pure logic core (global `self.SentinelCore`). ISOLATED-world copy is `guard-core.isolated.js`.
- `injected.js` — runs in MAIN world; records the clicked anchor + resolved host.
- `content.js` — runs in isolated world; bridges click-intent, raises the in-page "ask" panel.
- `service_worker.js` — navigation classifier + approvals + DNR.
- `blocked.html/.js` — fallback interstitial when there is no previous page.
- `popup.*` — toolbar UI.

## The two hard requirements (must always stay green)
1. **Approve once ⇒ never re-block.** `classifyNavigation` honours `approved===true` FIRST,
   even for ad hosts. `grantApproval(tabId,url,chain)` stores the host-set + 12s window (`APPROVAL_TTL=12000`).
2. **Catch the real redirects.** Force-block only when the chain contains a real ad host
   (`dest.viaAd`) — a pure gateway (adf.ly) whose final dest is a normal site must be ALLOWED (unwrap).

## The two v4.1 requirements (also never regress)
1. **Settings apply LIVE.** `service_worker.js` listens to `chrome.storage.onChanged` (any
   writer), re-applies DNR + badge and broadcasts; `injected.js` `syncPatches()` installs the
   MAIN-world patches ONLY while `enabled`, and restores the natives when off; `content.js`
   `applySettings()` arms/disarms its listeners and `teardown()` closes prompts. So "off" and
   every other toggle take effect with **no reload and no remove/re-add**. The `set-settings`
   handler also sends an explicit `activate`/`deactivate`.
2. **Human checks are never swallowed.** `isBotCheckUrl()` (Cloudflare `/cdn-cgi/challenge-platform/`,
   `challenges.cloudflare.com`, reCAPTCHA, hCaptcha, DataDome, PerimeterX, Arkose, AWS WAF,
   DDoS-Guard) is allowed in `classifyTarget`/`classifyPopup` and in `classifyNavigation` for
   BOTH the `toUrl` and `fromUrl` (the challenge EXIT hop is cross-site with no gesture).
   `showInterstitial` must NOT have a silent `blockCount > 6` early-return; `askNavigation`
   pushes `ask-navigation` directly (retried) so a bfcache restore still asks.

## Gotchas
- Chrome **dedups a content-script file by name across MAIN & isolated worlds**. So `guard-core.isolated.js`
  must be a BYTE-IDENTICAL copy. After every edit to `guard-core.js`: `node tests/sync-core.mjs`.
  `tests/core-parity.test.js` enforces equality.
- Chrome 137+ ignores `--load-extension`. Use Chromium/CFT:
  `~/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome` (Google Chrome for Testing 159).
- E2E maps challenge hosts via `--host-resolver-rules`; the real `challenges.cloudflare.com` is
  HSTS-preloaded so the suite uses `cf-gate.example.net` (not preloaded) and matches on the
  `/cdn-cgi/challenge-platform/` path instead.
- Nav modes: `smart` (default) / `ad` / `all` / `off`.

## Tests
- `node tests/guard.test.js`        → 44/44 unit
- `node tests/core-parity.test.js`  → mirror equality
- `node tests/e2e/run.mjs`          → 49/49 in real Chromium (needs playwright-core + the local server)

## Release flow
1. Bump `package.json` + `manifest.json` version.
2. Add a `CHANGELOG.md` entry.
3. Commit, `git tag vX`, push tag.
4. `gh release create vX` with the changelog body.
