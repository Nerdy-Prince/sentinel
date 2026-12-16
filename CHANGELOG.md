# Changelog

All notable changes to **Nerdy Prince · Sentinel** are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/), and this
project adheres to [Semantic Versioning](https://semver.org/).

## [4.1.0] — 2026-12-16

**Live settings + human checks.** Two long-standing complaints, both fixed for good.

### Fixed
- **“Turning it off does nothing until I remove and re-add the extension.”** The
  MAIN-world patches (`window.open`, `form.submit()`, meta-refresh, link hardening)
  were installed once at `document_start` and never removed, and no context reacted
  to a settings change, so an open tab kept the settings it booted with.
  - `injected.js` now installs those patches **only while the shield is on** and
    restores the native APIs the moment it is turned off (`syncPatches()`).
  - `content.js` arms/disarms its listeners from `applySettings()` and exposes a
    teardown that also closes open prompts and stops cosmetic cleanup.
  - `service_worker.js` subscribes to `chrome.storage.onChanged`, so a settings
    write from the popup, the options page or anywhere else is applied **live**
    (rules, badge and a broadcast to every open tab) — no reload, no re-install.
  - Turning the master switch off now clears the dynamic DNR rules immediately and
    broadcasts an explicit `deactivate`; turning it back on restores everything.
- **Cloudflare “verify you are human” was swallowed with no question.** When a site
  handed the tab to `challenges.cloudflare.com`, the challenge was solved, and then
  the challenge redirected back to the real page, that exit hop (cross-site, no
  gesture) was classified as a hijack and bounced — and because the guard also had a
  silent “stop after 6 blocks” cutoff, the user was never asked anything.
  - Human-verification flows (Cloudflare Turnstile/challenge, reCAPTCHA, hCaptcha,
    DataDome, PerimeterX, Arkose, AWS WAF, DDoS-Guard, `/cdn-cgi/challenge-platform/`)
    are now recognised (`isBotCheckUrl`) and **allowed in both directions**, so a
    real challenge runs to completion; only non-challenge hops remain protected.
  - Removed the silent block cutoff: every stopped navigation now raises the prompt,
    and the ask is delivered even when a page is restored from the bfcache (a direct
    `ask-navigation` push with retries, not just the `page-ready` handshake).
  - Duplicate prompts for the same hop are de-duplicated.

### Added
- **“Pass the ‘not a robot’ check”** toggle (on by default) and a
  `guardBotChecks` setting.
- Unit tests for `isBotCheckUrl`, the challenge target/exit hops and CAPTCHA pop-ups;
  end-to-end checks for live disable, the Cloudflare flow and live storage sync.

### Tests
- `node tests/guard.test.js` → **44/44**
- `node tests/e2e/run.mjs` → **49/49** in real Chromium

## [4.0.0] — 2026-12-07

**The precision rebuild.** v3 was conservative: it caught the *automatic* redirects a
site makes on load, but it left the *real* hijacks — a button that ships you to an
advertiser, an ad pop-up on a click, a gateway chain — completely alone. And once you
approved a redirect it re-blocked the next hop, so “allow” never worked.

### Fixed (the two reported bugs)
- **“I allow it and it still blocks me.”** Approvals are now stored as a **chain** of
  allowed hosts with a 12-second window (`approve-nav` carries the whole chain). A site
  that replays `start → gateway → final` is approved once and then goes through. Verified
  end-to-end.
- **“It only blocks the redirects every site uses to reach the real site, not the button
  and ad redirects.”** Clicks are now judged by their **full resolved chain**
  (`effectiveDestination` / `classifyClick`), so an `?url=` gateway that ends on an ad host
  is caught before it navigates; and the MAIN-world guard records the **click’s intended
  host**, which the tab-level guard uses to tell an intended hop from a hijack.

### Added
- **Smart navigation mode** (new default): stop ad hosts **and** cross-site hops you did
  not intend (no-gesture redirects, and clicks that land elsewhere).
- **Click-intent tracking** across worlds (`injected.js` → `content.js` → `service_worker.js`)
  so a button/ad hijack right after a click is caught.
- **In-page “ask” for script/server redirects**: the guard bounces the tab back to the
  page it came from and raises the approval panel there (with the interstitial as the
  fallback when there is no previous page).
- **Chain display** in the approval card and interstitial (`.np-chain`), so you can see
  `adf.ly → x.doubleclick.net` before deciding.
- New stats: **click-hijacks** and **ad** blocks; a compact 4×2 stat grid.
- New unit tests for `classifyClick`, chain resolution and the smart-mode gestures.
- New end-to-end checks for the two v3 bugs, the multi-hop gateway and the button hijack.

### Changed
- **Full visual redesign.** New “Sentinel” identity (mint/blue/violet on a near-black
  grid), a redesigned popup with a mode picker, and a redesigned interstitial.
- Renamed from **Comic Guard — Anti-Redirect Shield** to **Sentinel — Anti-Redirect & Ad
  Shield** (the old name was a poor fit; this is a general-purpose shield).
- The shared decision core moved from `self.ComicGuardCore` to `self.SentinelCore`.
- **Rewritten for clarity**: `guard-core.js`, `injected.js`, `content.js`,
  `service_worker.js`, `popup.*`, `blocked.*`.

## [3.0.0] — 2026-12-06

The precision release. v2 was strict but blind: it blocked *every* pop-up and
*every* cross-site hop, which broke legitimate flows while autonomous ad pop-ups
and ad hosts still slipped through. v3 attaches every decision to a concrete
signal.

### Changed
- **Pop-up policy rewritten.** A window is blocked only when it targets a known
  ad/tracker/redirector host or is opened with **no user gesture**. Same-origin
  and same-site windows, auth/checkout hosts and genuine gesture-driven windows
  now open normally — this fixes the GitHub profile-editor false positive.
- **Navigation guard defaults to `ad` ("known ads only")** instead of `all`.
  Robot-check, OAuth and other legitimate server redirects are no longer bounced.
  A stricter `all` mode remains and now spares typed / bookmarked / reloaded /
  back-forward navigations, same-site hops and recently-clicked pages.
- **Settings migration:** upgrading from v2 resets the old `all` default to `ad`
  once, so an upgrade stops over-blocking.
- **Redirect unwrapping is conservative.** Only known ad-gateways or URLs whose
  path literally says `redirect/out/go/...` are unwrapped, so an OAuth
  `redirect_uri` is never rewritten to the callback URL.
- **Link hardening** compares *sites* (eTLD+1), not origins, so going from
  `example.com` to `cdn.example.com` is no longer treated as leaving the site.
- **Click-jacking guard** now only fires on transparent, high-z, full-screen
  layers and never inside a real `dialog`/`role="dialog"` modal — no more
  blocking legitimate modal backdrops.
- **Cosmetic cleanup** is limited to ad-specific selectors (no generic
  `modal`/`popup`/`interstitial` classes that could remove real UI).

### Added
- **Broadened ad/tracker host list** and a dedicated `KNOWN_SHORTENERS` list.
  Plain shorteners (`t.co`, `bit.ly`, ...) are no longer blocked; only monetised
  ad gateways are.
- **YouTube ad handling:** static DNR rules for `youtube.com/pagead`,
  `api/stats/ads`, `get_midroll_info`, `ptracking`, `adformat=` video segments
  and ad SDKs; plus in-player overlay cleanup and skip-button clicks.
- **New unit tests** for pop-up classification, the navigation guard, same-site
  grouping and the OAuth `redirect_uri` guard (27 total).
- **New end-to-end checks** for same-site / gesture pop-ups, automatic pop-up
  blocking, the `redirect_uri` guard, and the default mode letting a legitimate
  server redirect through (44 total).
- `decodeRedirect` and `classifyPopup` now return precise reasons.

### Fixed
- `yandex.ru/ads` in the host list normalized to `yandex.ru` and wrongly
  classified the entire Yandex portal as an ad host — removed.
- The `?url=` unwrapper could rewrite OAuth login links to their callback.

## [2.1.0] — 2026-12-05

### Added
- **Dedicated warning interstitial** (`blocked.html`) for redirects that cannot be
  caught inside the page. It shows the blocked destination and source, and offers
  *Open once · Always allow · Go back*. Being an extension page, sites can no
  longer win a redirect loop against the guard.
- **Strict navigation guard by default** (`navGuardMode: "all"`): any cross-site
  navigation the user did not explicitly start (typed / bookmark / reload /
  back-forward) is intercepted.
- Branding and GitHub links across the UI, popup, warning page and README.
- E2E coverage for 8 programmatic redirect vectors, server-side redirects and
  div click-hijacking.

### Fixed
- The isolated content script never ran because Chrome de-duplicates a
  content-script file used in both `MAIN` and isolated worlds; the shared core now
  ships as a distinct mirror (`guard-core.isolated.js`).
- Removed the impossible `location.*` patching that could never work on modern
  Chrome (`Location` properties are non-configurable).
- Meta refresh is now blocked *before insertion* instead of removed after the
  fact, which was too late for zero-delay refreshes.

## [2.0.0] — 2026-12-05

### Added
- Full rewrite: layered architecture (`guard-core`, `injected`, `content`,
  `service_worker`), Shadow-DOM approval panel, toast notifications, blocked
  activity log, declarativeNetRequest ad blocking, tab-level navigation guard.
- npm/Playwright end-to-end test suite running in real Chromium.

## [1.0.0] — 2026-12-04

### Added
- Initial release (legacy). Superseded by 2.0.0.
