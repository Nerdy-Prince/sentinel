# <img src=".github/np/logo.svg" width="44" height="44" align="absmiddle" alt=""> Sentinel

Sentinel detects attempts to send a click somewhere other than the link you chose. It targets unwanted redirects and ad pop-ups while allowing ordinary navigation.

![Sentinel — Redirect & pop-up protection](.github/np/banner.png)

<p align="center">
  <img alt="Manifest" src="https://img.shields.io/badge/Manifest-V3-56e1c0?style=flat-square">
  <img alt="Version" src="https://img.shields.io/badge/version-4.0.0-57d999?style=flat-square">
  <a href="https://github.com/Nerdy-Prince/sentinel/blob/main/LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MITNC-1.0-blue
  <a href="https://github.com/Nerdy-Prince"><img alt="Author" src="https://img.shields.io/badge/by-Nerdy%20Prince-ffcf6b?style=flat-square"></a>
  <a href="https://x.com/Nerdy_Prince1"><img alt="X" src="https://img.shields.io/badge/X-%40Nerdy_Prince1-000000?style=flat-square&logo=x&logoColor=white"></a>
</p>

**Sentinel** is a professional **anti-redirect, anti-popup and anti-ad** extension for
Chrome / Chromium (Manifest V3). It is the ground-up v4 rebuild that fixes the two v3
bugs people hit most:

> **“I allow it and it still blocks me.”** → In v4 an approval is remembered by its whole
> redirect **chain** for a short window, so a site that replays `start → gateway → final`
> is approved *once* and then simply goes through.
>
> **“It blocks the boring redirects but not the button/ad ones.”** → v4 judges a click by
> its **full destination chain** (unwrapping every `?url=`/`?u=`/`?redirect=` hop) and
> judges a navigation by what you **actually did**: a hop that follows a click but lands
> somewhere else, or arrives with no click at all, is the real hijack and gets stopped.

**Made by [Nerdy Prince](https://github.com/Nerdy-Prince)** · **X: [@Nerdy_Prince1](https://x.com/Nerdy_Prince1)** · **Repo: [Sentinel](https://github.com/Nerdy-Prince/sentinel)**

## 📸 Preview

![popup](docs/popup.png)

## ✨ What’s new

### v4.1 — live settings & human checks

| Problem you felt | v4.1 fix |
|---|---|
| Turning the shield off did nothing until I removed and re-added the extension | The MAIN-world patches and the guard are now **switched off instantly** (`deactivate` + teardown); settings written anywhere are applied **live** via `storage.onChanged` — no reload, no re-install. |
| The Cloudflare “verify you are human” check was swallowed and I was never asked | Human-verification flows (Turnstile, reCAPTCHA, hCaptcha, DataDome, `/cdn-cgi/challenge-platform/`…) are **passed through in both directions**, and a stopped navigation **always** raises a prompt (the silent “stop after 6 blocks” cutoff is gone). |

### v4 — the precision rebuild

| Problem you felt | v4 fix |
|---|---|
| Approving a redirect flashed it away and blocked it again | **Chain approvals**: once you allow, every hop of that chain is allowed for 12 s (and the host is remembered). |
| “Comic reading” style links between chapters were blocked | Same-origin / same-site hops are always allowed; only **cross-site** hops are ever questioned. |
| Ad buttons popped a tab the instant you clicked a video | The popup/intent guard records where the click pointed; a window that goes elsewhere is stopped. |
| Search boxes shipped you to an ad page | Gateway chains that resolve to an ad host are blocked **before** navigation, with the chain shown. |
| A real pop-up (login, share) got blocked | Only ad hosts and **no-gesture** windows are blocked; genuine gesture windows open. |
| Legitimate server redirects (robot checks, OAuth) were bounced | New **smart** mode only stops cross-site hops that aren’t click-matched; same-site and approved hops pass. |

## 🧱 How it works (layers)

| Layer | File | Responsibility |
|---|---|---|
| **Decision core** | `guard-core.js` | Pure, side-effect-free logic: chain unwrapping (`effectiveDestination`), click classification (`classifyClick`), popup and navigation decisions. Identical in both worlds and in Node tests. |
| **MAIN-world guard** | `injected.js` | Runs at `document_start`: patches `window.open`, neutralises `meta refresh`, patches `form.submit()`, hardens links, and **records the click’s intended host**. |
| **Isolated brain** | `content.js` | Captures click/form/overlay events, the approval panel in a **Shadow DOM**, toasts, cosmetic cleanup, and the nonce-protected bridge. |
| **Service worker** | `service_worker.js` | Settings, stats, DNR rules, and the **tab-level navigation guard** with **chain-based approvals**. |
| **Warning page** | `blocked.html` / `blocked.js` | The dedicated interstitial for redirects the page can’t catch. Being an extension page, a site can never loop it. |

### The three modes

- **Smart (recommended)** — stop ad hosts **and** any cross-site hop you didn’t intend:
  no-gesture redirects, and clicks that land somewhere other than they pointed. A
  legitimate same-site hop or a click-matched destination is allowed.
- **Ads only** — only ad / gateway / blocklisted hosts are stopped (most conservative).
- **Strict** — every cross-site hop you didn’t start explicitly (typed, bookmark, reload,
  back/forward) is stopped; may need a payment/SSO domain in the allowlist.
- Plus **Off** for the navigation guard.

## ⚙️ Settings

| Setting | Default | What it does |
|---|---|---|
| Master switch | ✅ | Turning it off stops all layers |
| Ask before redirect | ✅ | Interactive approval panel |
| External-click guard | ✅ | Cross-site link clicks are stopped and asked |
| Pop-up blocking | ✅ | Hostile pop-ups (ad hosts, or no gesture) are stopped; real ones open |
| Meta-refresh guard | ✅ | Automatic page jumps are stopped |
| Form guard | ✅ | Programmatic form posts to another site are blocked |
| Anti click-jacking | ✅ | Transparent full-screen ad overlays are neutralised |
| Unwrap redirect links | ✅ | Ad-gateway `?url=` links become their direct destination |
| Ad cleanup | ✅ | Removes ad banners, iframes and YouTube ad overlays |
| Navigation guard mode | Smart | Smart / Ads only / Strict / Off |
| Pop-ups for allowlisted domains | ❌ | Strict: only allowlisted/safe hosts may open a window |
| Pass the “not a robot” check | ✅ | Cloudflare/Turnstile/reCAPTCHA/hCaptcha challenge flows are never treated as ads |

**Allowlist:** domains a redirect may go to without asking.
**Blocklist:** domains that no request or redirect may reach.

## 🚀 Install

```bash
git clone https://github.com/Nerdy-Prince/sentinel.git
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick the `sentinel` folder.
3. Reload any open tab once (scripts inject into fresh pages).

> ⚠️ Chrome 137+ disables `--load-extension` in the official build; use the
> `chrome://extensions` UI, or Chromium / Chrome for Testing.

## 🧪 Tests

```bash
# unit tests (no browser) — 44 cases
node tests/guard.test.js
node tests/core-parity.test.js

# real end-to-end tests in Chromium (Playwright) — 49 checks
npm install          # installs playwright-core once
node tests/e2e/run.mjs
```

The end-to-end suite runs in a real browser and specifically covers the v3 failure modes:
a **multi-hop gateway** that ends on an ad host, **approving** an ad-host redirect and
confirming it is **no longer re-blocked**, a **button hijack** right after a click, a
**legitimate server redirect** that now raises a prompt or lands instead of silently
blocking, plus injection, same-site flows, pop-ups, meta-refresh, forms, overlays,
`_blank`, DNR network blocking and a clean popup render.

## ⚠️ Honest limitations

- **Server-side redirects (HTTP 30x)** can only be judged at commit time. In smart mode a
  cross-site one raises an in-page prompt (the tab is bounced back to the page it came
  from) or the interstitial; a same-site/previously-approved one passes.
- When the destination loads for a moment before the guard reacts, its own scripts may run
  briefly; its pop-ups and ad requests are still blocked.
- **Strict mode** deliberately stops any cross-site navigation you didn’t start; a payment
  gateway or SSO hop may need the domain in the allowlist.
- `javascript:` / `data:` and SPA `pushState` changes are not new navigations and are not
  blocked, so reading is not broken.

## 🛠️ Troubleshooting

| Problem | Fix |
|---|---|
| The approval panel doesn’t appear | Make sure “Ask before redirect” is on and reload the page |
| A redirect still happens | Check the mode; **Strict** gives maximum coverage. Reload after changing settings |
| The warning page appears for a site I want | Add the domain to **Allowed domains** or use **Ads only** mode |
| A real pop-up was blocked | Use *Open* in the toast/log, or allowlist the domain |
| The site broke | Add the domain to **Allowed domains** |

---

<div align="center">

⭐ If you like it, give the <a href="https://github.com/Nerdy-Prince/sentinel">repo</a> a star.

**Crafted with 👑 by <a href="https://github.com/Nerdy-Prince">Nerdy Prince</a>** · <a href="https://x.com/Nerdy_Prince1">𝕏 @Nerdy_Prince1</a>

</div>

---

## فارسی

**سنتینل** سپر حرفه‌ای **ضد ریدایرکت، ضد پاپ‌آپ و ضد تبلیغات** برای Chrome / Chromium
(Manifest V3) است. نسخهٔ ۴ بازنویسی کامل از صفر است؛ نسخهٔ ۴٫۱ دو مشکل دیگر را حل می‌کند:

> **«خاموش کردن هیچ اثری ندارد تا وقتی اکستنشن را حذف و دوباره اضافه کنم.»** → اکنون هر
> تنظیم (از جمله خاموش/روشن) **درجا و بدون ریلود** روی همهٔ تب‌های باز اعمال می‌شود؛ پچ‌های
> MAIN-world هم لحظه‌ای برداشته می‌شوند.
>
> **«چک کلادفلر (آیا ربات هستی) را بی‌سروصدا می‌خورد و از من هیچ نمی‌پرسد.»** → جریان‌های
> تأیید انسان (Cloudflare Turnstile، reCAPTCHA، hCaptcha، `/cdn-cgi/challenge-platform/`)
> در **هر دوجهت** عبور داده می‌شوند، و هر ناوبری متوقف‌شده **همیشه** سؤال را نشان می‌دهد
> (قطع‌کنندهٔ خاموشِ «بعد از ۶ بلاک ساکت شو» حذف شد).

> **نسخهٔ ۴:** **«اجازه می‌دهم ولی باز بلاک می‌شود.»** → در v4 یک تأیید به‌صورت **کل زنجیرهٔ**
> ریدایرکت برای چند ثانیه ذخیره می‌شود؛ سایتی که `شروع → واسطه → مقصد` را تکرار کند یک‌بار
> تأیید می‌شود و بعد رد می‌شود.
> **«ریدایرکت‌های واقعی و تبلیغاتی را نمی‌گیرد.»** → v4 هر کلیک را با **کل مقصد نهایی**
> (بازکردن همهٔ `?url=`/`?u=`/`?redirect=`) داوری می‌کند.

### سه حالت

- **هوشمند (پیشنهادی)** — تبلیغات **و** هر خروج خارجیِ ناخواسته را می‌گیرد؛ هم‌سایت و
  مقصدِ مطابقِ کلیک عبور می‌کنند.
- **فقط تبلیغات** — تنها دامنه‌های تبلیغاتی/واسطه/بلاک‌شده.
- **سخت‌گیرانه** — هر خروج خارجیِ بدون شروعِ تو (تایپ/بوکمارک/ریلود/عقب‌وجلو).
- به‌علاوه **خاموش**.

### نصب

1. `chrome://extensions` را باز کن و **Developer mode** را روشن کن.
2. **Load unpacked** و پوشهٔ `sentinel` را انتخاب کن.
3. هر تبِ باز را یک‌بار Reload کن.

### تست‌ها

```bash
node tests/guard.test.js        # ۴۴ تست واحد
node tests/e2e/run.mjs           # ۴۹ بررسی سرتاسری در مرورگر واقعی
```

---

**ساختهٔ [Nerdy Prince](https://github.com/Nerdy-Prince)** · **X: [@Nerdy_Prince1](https://x.com/Nerdy_Prince1)** · **مخزن: [Sentinel](https://github.com/Nerdy-Prince/sentinel)**

---

<!-- np-star -->
## ⭐ Like this project?

If this project was useful to you, please consider leaving a **⭐ star** on GitHub.
It costs you nothing, but it helps the project get discovered by others who need it —
and it's a big motivation for me to keep improving it.

- ⭐ **Star on GitHub:** [https://github.com/Nerdy-Prince/sentinel](https://github.com/Nerdy-Prince/sentinel)
- 🐦 **Follow on X:** [@Nerdy_Prince1](https://x.com/Nerdy_Prince1)
- 💻 **More of my projects:** [github.com/Nerdy-Prince](https://github.com/Nerdy-Prince)

