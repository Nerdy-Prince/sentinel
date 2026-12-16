/**
 * Sentinel — guard-core.js   (v4)
 * Nerdy Prince · shared, side-effect-free decision core.
 *
 * Loaded in BOTH the isolated content-script world and the page's MAIN world, and
 * imported directly by the Node unit tests. It must never touch the DOM.
 *
 * v4 philosophy — catch the *real* hijacks, in the right order:
 *
 *   1. A user's explicit choice always wins. Every decision carries a precise
 *      `reason` and, when blocked, a `nextUrl` so the guard can offer the exact
 *      destination back. (In v3 an approved hop to a known‑ad host was re‑blocked
 *      forever — the "I allow it and it still blocks me" bug.)
 *   2. Judge a click by its whole *destination chain*, not just the first hop.
 *      `?url=`, `?u=`, `?redirect=`… gateways are resolved transitively, so a link
 *      that looks harmless but ends on an ad host is caught.
 *   3. Judge a navigation by what the user actually intended. A hop that follows
 *      a real gesture is allowed when it lands where the click pointed; a hop that
 *      follows a gesture but lands somewhere *else*, or arrives with no gesture at
 *      all, is the classic hijack and is stopped.
 *
 * Nothing here blocks merely because a user "left the site".
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SentinelCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * Knowledge bases
   * ------------------------------------------------------------------ */

  // Query keys a gateway/affiliate hop uses to carry the real destination.
  const STRONG_REDIRECT_KEYS = new Set([
    'url', 'uri', 'u', 'redirect', 'redirect_uri', 'redirect_url', 'redirecturl',
    'redir', 'target', 'to', 'dest', 'destination', 'out', 'go', 'link', 'linksrc',
    'jump', 'adurl', 'clickurl', 'click_url', 'href', 'r', 'away', 'visit',
    'goto', 'continueurl', 'continue_url', 'nav', 'navigation', 'forward', 'final',
    'next_url', 'nexturl', 'targeturl', 'target_url', 'location', 'return_to'
  ]);
  const WEAK_REDIRECT_KEYS = new Set([
    'q', 'query', 'next', 'page', 'p', 'n', 'ref', 'referrer', 'return', 'returnurl',
    'open', 'site', 'frame', 'src', 'l', 'continue', 'callback', 'file', 'link_url'
  ]);

  // A path segment that signals a redirect/interstitial endpoint.
  const REDIRECT_PATH_RE = /(^|\/)(redirect|redir|go|goto|out|away|away2|external|exit|visit|jump|link|url|click|clk|ads?|adv|aff|affiliate|partner|track|tracking|gate|gateway|interstitial|lp|landing|promo|sponsor|offer)(\/|$)/i;

  // Pure ad / tracker / analytics / ad-SDK hosts. Never a legitimate destination.
  const KNOWN_AD_HOSTS = [
    // Google / DoubleClick
    'googlesyndication.com', 'doubleclick.net', 'googleadservices.com',
    'adservice.google.com', 'adservice.google.co.uk', 'googletagservices.com',
    'googletagmanager.com', 'google-analytics.com', 'analytics.google.com',
    'imasdk.googleapis.com', '2mdn.net', 'app-measurement.com',
    // Mediators / DSPs / exchanges
    'amazon-adsystem.com', 'adnxs.com', 'adnxs-simple.com', 'adsrvr.org', 'adsrvr.com',
    'scorecardresearch.com', 'quantserve.com', 'quantcast.com',
    'taboola.com', 'outbrain.com', 'criteo.com', 'criteo.net',
    'pubmatic.com', 'rubiconproject.com', 'openx.net', 'casalemedia.com',
    'contextweb.com', 'indexww.com', 'sharethrough.com', 'teads.tv', 'spotxchange.com',
    'media.net', '33across.com', 'bidswitch.net', 'districtm.io', 'ezoic.net', 'ezoic.com',
    'adthrive.com', 'yieldmo.com', 'sovrn.com', 'lijit.com', 'gumgum.com',
    'adform.net', 'smartadserver.com', 'sizmek.com', 'flashtalking.com',
    'turn.com', 'mediaplex.com', 'mathtag.com', 'tapad.com',
    'agkn.com', 'rlcdn.com', 'krxd.net', 'demdex.net', 'everesttech.net',
    'advertising.com', 'atwola.com', 'tribalfusion.com', 'yieldmanager.com', 'zedo.com',
    // Pop / push ad networks
    'popads.net', 'popadscdn.net', 'propellerads.com', 'propellerpops.com',
    'onclickads.net', 'onclckpro.com', 'exoclick.com', 'exosrv.com',
    'adsterra.com', 'hilltopads.net', 'adcash.com', 'adscdn.net', 'ad-maven.com',
    'adnow.com', 'zeropark.com', 'trafficfactory.biz', 'trafficjunky.com',
    'juicyads.com', 'twistads.com', 'clickadu.com', 'adcolony.com', 'applovin.com',
    'adroll.com', 'mgid.com', 'revcontent.com', 'dtscout.com', 'bidvertiser.com',
    'serving-sys.com', 'adsafeprotected.com', 'moatads.com', 'adblade.com',
    'adengage.com', 'zergnet.com', 'disqusads.com', 'adgebra.co.in', 'adgebra.com',
    // Social / mobile trackers & ad SDKs
    'ads-twitter.com', 'static.ads-twitter.com', 'analytics.twitter.com',
    'ads.linkedin.com', 'px.ads.linkedin.com', 'bat.bing.com', 'c.bing.com',
    'connect.facebook.net', 'facebook.net', 'branch.io', 'appsflyer.com',
    'adjust.com', 'kochava.com', 'vungle.com', 'chartboost.com', 'inmobi.com',
    'mopub.com', 'unityads.unity3d.com',
    // Analytics suites that only profile you
    'hotjar.com', 'clarity.ms', 'mixpanel.com', 'segment.io', 'amplitude.com',
    'crwdcntrl.net', 'bluekai.com', 'exelator.com', 'addthis.com', 'sharethis.com'
  ];

  // Pay-per-click / monetised "you must pass this" gateways. These are the only
  // hosts we unwrap (?url=) and, by default, block: their whole purpose is to bounce you.
  const KNOWN_REDIRECTORS = [
    'adf.ly', 'adfoc.us', 'adco.la', 'adfocus.com', 'adfly-mirror.com',
    'sh.st', 'shield.ski', 'shorte.st', 'short.to', 'linkvertise.com',
    'linkvertise.net', 'up-to-down.net', 'filecrypt.cc', 'cuty.io',
    'shrinkme.io', 'shrinkearn.com', 'shrtfly.com', 'clk.sh', 'clk.ink',
    'clicksfly.com', 'adrinolinks.in', 'uii.io', 'fc.lc', 'exe.io', 'exey.io',
    'ceesty.com', 'payskip.org', 'q.gs', 'j.gs', 'u2p.ru', 'gg.gg', 'clk.im',
    'adshrink.it', 'shrinkforprofit.com', 'ay.gy', 'bc.vc', 'ouo.io',
    'sub2unlock.com', 'sub2unlock.net', 'sub2unlock.io', 'yoshare.net', 'tii.ai',
    'mboost.me', 'boost.ink', 'gplinks.co', 'gplinks.in', 'try2link.com',
    'ez4short.com', 'shrinke.me', 'shortmoz.com', 'shrinkforearn.in', 'earn4link.in',
    'linkshortify.com', 'droplink.co', 'clickscoin.com', 'go.flow-forge.com'
  ];

  // Plain link shorteners. Never *blocked* (t.co would break every X link); they
  // are listed so the UI can flag that the destination is hidden.
  const KNOWN_SHORTENERS = [
    't.co', 'bit.ly', 'bit.do', 'goo.gl', 'goo.gle', 'tinyurl.com', 'rb.gy',
    'is.gd', 'v.gd', 'ow.ly', 'buff.ly', 'mcaf.ee', 'qr.net', 'x.co', 's.id',
    'po.st', 'cutt.ly', 'rebrand.ly', 'shorturl.at', 'trib.al', 'lnk.to',
    'urlz.fr', 'surl.li', 'shorturl.gg', 'lean.co', 'ht.ly', 's2r.co'
  ];

  /**
   * Human-verification / bot-check infrastructure (Cloudflare Turnstile, reCAPTCHA,
   * hCaptcha, DataDome, PerimeterX…). A redirect through these is a legitimate
   * "prove you are human" flow, never an ad — so the guard must let the user
   * through instead of swallowing the hop after the challenge is solved.
   */
  const BOT_CHECK_HOSTS = [
    'challenges.cloudflare.com', 'challenge.cloudflare.com',
    'challenges.cloudflare.com.cdn.cloudflare.net',
    'hcaptcha.com', 'newassets.hcaptcha.com', 'js.hcaptcha.com', 'imgs.hcaptcha.com',
    'recaptcha.net', 'www.recaptcha.net',
    'captcha-delivery.com', 'geo.captcha-delivery.com',
    'perimeterx.net', 'captcha.px-cdn.net', 'clients.px-cdn.net',
    'arkoselabs.com', 'client-api.arkoselabs.com', 'funcaptcha.com',
    'awswaf.com', '*.token.awswaf.com', 'k-intelligence.kasada.io',
    'ddos-guard.net', 'check.ddos-guard.net', 'ct.captcha-delivery.com'
  ];

  // Paths / query keys a challenge flow always carries.
  const BOT_CHECK_PATH_RE = /(\/cdn-cgi\/challenge-platform\/|\/cdn-cgi\/l\/chk_|\/cdn-cgi\/chk_|\/__cf_chl|__cf_chl_|challenge-platform|\/turnstile\/|\/recaptcha\/|\/hcaptcha\/|funcaptcha|px-captcha|_Incapsula_Resource|\/captcha\/)/i;
  const BOT_CHECK_TITLE_RE = /(just a moment|verify you are human|are you a robot|checking (if the site connection is secure|your browser)|attention required|one more step|human verification|robot check|ddos-guard|در حال بررسی|آیا ربات)/i;

  // Hosts that may open as a pop-up on a genuine user gesture (login, identity,
  // checkout) even when it is a different site.
  const POPUP_SAFE_HINT = [
    'accounts.google.com', 'login.live.com', 'login.microsoftonline.com',
    'appleid.apple.com', 'github.com', 'paypal.com', 'stripe.com',
    'checkout.stripe.com', 'js.stripe.com', 'auth0.com', 'okta.com',
    'onelogin.com', 'amazon.com', 'booking.com'
  ];

  // Transitions the browser reports when the *user* asked for the navigation.
  const TRUSTED_TRANSITIONS = new Set([
    'typed', 'auto_bookmark', 'start_page', 'reload', 'form_submit',
    'keyword', 'keyword_generated', 'generated', 'auto_toplevel'
  ]);

  /** Every host we can prove is advertising / tracking infrastructure. */
  const TRACKER_HOSTS = KNOWN_AD_HOSTS.concat([
    'scorecardresearch.com', 'quantserve.com', 'crwdcntrl.net', 'bluekai.com'
  ]);

  /* Common multi-label public suffixes (small, pragmatic subset). */
  const MULTI_PART_SUFFIXES = new Set([
    'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk', 'sch.uk',
    'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
    'co.nz', 'net.nz', 'org.nz', 'co.jp', 'ne.jp', 'or.jp', 'co.kr',
    'com.br', 'com.mx', 'com.ar', 'com.tr', 'com.cn', 'com.tw', 'com.hk',
    'com.sg', 'com.my', 'com.sa', 'com.ae', 'co.in', 'co.za', 'co.il',
    'co.id', 'co.th', 'com.pk', 'com.bd', 'com.ng', 'co.ke', 'github.io',
    'pages.dev', 'web.app', 'firebaseapp.com', 'herokuapp.com', 'vercel.app'
  ]);

  /* ------------------------------------------------------------------ *
   * Host helpers
   * ------------------------------------------------------------------ */

  function normalizeHost(input) {
    if (input == null || input === '') return '';
    let s = String(input).trim().toLowerCase();
    s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
    s = s.split(/[\/?#@:]/)[0];
    s = s.replace(/^\.+/, '').replace(/^www\./, '');
    return s;
  }

  /** Exact host match, or any subdomain of the rule. */
  function hostMatches(host, rule) {
    const h = normalizeHost(host);
    let r = normalizeHost(rule);
    if (!h || !r) return false;
    if (r.indexOf('/') !== -1) r = r.split('/')[0];
    return h === r || h.endsWith('.' + r);
  }

  function matchAny(host, rules) {
    if (!Array.isArray(rules) || !rules.length) return false;
    for (let i = 0; i < rules.length; i++) {
      if (hostMatches(host, rules[i])) return true;
    }
    return false;
  }

  function toURL(value, base) {
    try {
      if (value == null) return null;
      return new URL(String(value), base || undefined);
    } catch (e) {
      return null;
    }
  }

  function isHttpURL(u) {
    return Boolean(u && (u.protocol === 'http:' || u.protocol === 'https:'));
  }

  function isHttpUrlString(value, base) {
    return isHttpURL(toURL(value, base));
  }

  function hostOf(value, base) {
    const u = toURL(value, base);
    return u ? u.hostname.toLowerCase() : '';
  }

  /** Best-effort eTLD+1 without shipping a full public-suffix list. */
  function registrableDomain(host) {
    const h = normalizeHost(host);
    if (!h) return '';
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return h; // IPv4
    if (h.indexOf(':') !== -1) return h;              // IPv6-ish
    const parts = h.split('.');
    if (parts.length <= 2) return h;
    for (const suffix of MULTI_PART_SUFFIXES) {
      if (h === suffix) return h;
      if (h.endsWith('.' + suffix)) {
        return parts.slice(-(suffix.split('.').length + 1)).join('.');
      }
    }
    return parts.slice(-2).join('.');
  }

  /** Two hosts belong to the same registrable site (www.example.com ~= api.example.com). */
  function sameSite(a, b) {
    const da = registrableDomain(a);
    const db = registrableDomain(b);
    return Boolean(da) && da === db;
  }

  /**
   * Is this URL part of a human-verification flow?
   *
   * Matched on the host, the path/query a challenge always uses, or (for the page
   * we are *leaving*) the challenge page's own URL. Deliberately conservative:
   * only curated providers and their unmistakable URL shapes.
   */
  function isBotCheckUrl(value, base) {
    const u = toURL(value, base);
    if (!isHttpURL(u)) return false;
    const host = u.hostname.toLowerCase();
    if (hostMatches(host, 'cloudflare.com') && /challenge/i.test(host)) return true;
    if (matchAny(host, BOT_CHECK_HOSTS)) return true;
    if (BOT_CHECK_PATH_RE.test(u.pathname)) return true;
    if (BOT_CHECK_PATH_RE.test(u.search)) return true;
    // Google's reCAPTCHA lives under google.com/recaptcha — host alone is too broad.
    if (/(^|\.)google\.com$/.test(host) && /^\/recaptcha\//i.test(u.pathname)) return true;
    return false;
  }

  function isKnownAdHost(host) { return matchAny(host, KNOWN_AD_HOSTS); }
  function isKnownRedirector(host) { return matchAny(host, KNOWN_REDIRECTORS); }
  function isKnownShortener(host) { return matchAny(host, KNOWN_SHORTENERS); }
  function isKnownTracker(host) { return matchAny(host, TRACKER_HOSTS); }
  function isSafePopupHint(host) { return matchAny(host, POPUP_SAFE_HINT); }

  /** Is this host something we must never let a page use? */
  function isForbiddenHost(host, cfg) {
    if (matchAny(host, cfg && cfg.customBlocklist)) return 'blocklist';
    if (isKnownAdHost(host)) return 'known-ad';
    if (isKnownRedirector(host)) return 'known-ad';
    return '';
  }

  /* ------------------------------------------------------------------ *
   * Redirect unwrapping
   * ------------------------------------------------------------------ */

  function looksLikeAbsoluteUrl(value) {
    const v = String(value || '').trim();
    if (/^https?:\/\//i.test(v)) return true;
    if (/^\/\/[a-z0-9-]/i.test(v)) return true;
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+([\/?#:]|$)/i.test(v) && /\.[a-z]{2,}/i.test(v);
  }

  /**
   * Peel redirect wrappers ("https://gate/?url=https%3A%2F%2Ftarget").
   *
   * Only unwraps a URL when the carrier is a known ad-gateway OR its path literally
   * says redirect/out/gate/... — otherwise legitimate parameters such as an OAuth
   * `redirect_uri` would be mistaken for a wrapper and the login flow rewritten.
   *
   * @returns {string|null} the decoded destination, or null when nothing matched.
   */
  function decodeRedirect(value, base) {
    let current = String(value == null ? '' : value).trim();
    if (!current) return null;
    let changed = false;

    for (let depth = 0; depth < 6; depth++) {
      const u = toURL(current, base);
      if (!isHttpURL(u)) return changed ? current : null;
      const host = u.hostname.toLowerCase();
      const knownRedirector = isKnownRedirector(host);
      const pathSaysRedirect = REDIRECT_PATH_RE.test(u.pathname);
      if (!knownRedirector && !pathSaysRedirect) return changed ? current : null;

      let next = null;
      u.searchParams.forEach(function (v, key) {
        if (next) return;
        const k = String(key).toLowerCase();
        const strong = STRONG_REDIRECT_KEYS.has(k);
        const weak = WEAK_REDIRECT_KEYS.has(k);
        if (!strong && !weak) return;
        if (!looksLikeAbsoluteUrl(v)) return;
        if (weak && !knownRedirector && !pathSaysRedirect) return;
        next = /^https?:\/\//i.test(v) ? v
          : (/^\/\//.test(v) ? u.protocol + v : 'https://' + v);
      });

      if (!next) return changed ? current : null;
      current = next;
      changed = true;
    }
    return changed ? current : null;
  }

  /**
   * Resolve a click/navigation to its FULL destination chain.
   *
   * @returns {{
   *   raw: string, final: string, finalHost: string,
   *   hosts: string[], chainLength: number,
   *   unwrapped: boolean, viaAd: boolean, viaRedirector: boolean, viaTracker: boolean
   * }}
   */
  function effectiveDestination(raw, base) {
    const start = String(raw == null ? '' : raw).trim();
    const chain = [];
    let current = start;
    let unwrapped = false;

    for (let depth = 0; depth < 6; depth++) {
      const u = toURL(current, base);
      if (!isHttpURL(u)) break;
      const host = u.hostname.toLowerCase();
      if (chain.indexOf(host) === -1) chain.push(host);
      const decoded = decodeRedirect(u.href, base);
      if (!decoded || decoded === current) break;
      current = decoded;
      unwrapped = true;
    }

    const final = current || start;
    const finalHost = hostOf(final, base);
    return {
      raw: start,
      final: final,
      finalHost: finalHost,
      hosts: chain.length ? chain : (finalHost ? [finalHost] : []),
      chainLength: chain.length,
      unwrapped: unwrapped,
      viaAd: chain.some(isKnownAdHost),
      viaRedirector: chain.some(isKnownRedirector),
      viaTracker: chain.some(isKnownTracker)
    };
  }

  /* ------------------------------------------------------------------ *
   * Decisions
   * ------------------------------------------------------------------ */

  function decision(action, reason, url, host) {
    return { action: action, reason: reason, url: url || '', host: host || '', nextUrl: url || '' };
  }

  /**
   * Classify a single navigation target (form action, meta-refresh URL, etc.).
   * @returns {{action:'allow'|'ask'|'block', reason:string, url:string, host:string, nextUrl:string}}
   */
  function classifyTarget(raw, cfg, currentHref) {
    cfg = cfg || {};
    if (cfg.enabled === false) return decision('allow', 'disabled');

    const value = String(raw == null ? '' : raw).trim();
    if (!value || value === '#' || value.charAt(0) === '#') {
      return decision('allow', 'in-page');
    }

    const u = toURL(value, currentHref);
    if (!u) return decision('block', 'unparseable', value);

    if (!isHttpURL(u)) {
      const proto = u.protocol;
      if (proto === 'mailto:' || proto === 'tel:' || proto === 'sms:') {
        return decision('allow', 'protocol');
      }
      return decision('block', 'scheme:' + proto, value);
    }

    const host = u.hostname.toLowerCase();

    // A human-verification hop is never an ad. Entering the challenge is allowed
    // so the check can actually run instead of being bounced back.
    if (cfg.enabled !== false && cfg.guardBotChecks !== false && isBotCheckUrl(u.href)) {
      return decision('allow', 'bot-check', u.href, host);
    }

    const forbidden = isForbiddenHost(host, cfg);
    if (forbidden) return decision('block', forbidden, u.href, host);

    const current = toURL(currentHref);
    if (isHttpURL(current)) {
      if (cfg.allowSameOrigin !== false && current.origin === u.origin) {
        return decision('allow', 'same-origin', u.href, host);
      }
      if (cfg.allowSameSite !== false && sameSite(current.hostname, host)) {
        return decision('allow', 'same-site', u.href, host);
      }
    }

    if (matchAny(host, cfg.allowlist)) return decision('allow', 'allowlist', u.href, host);

    return decision('ask', 'external', u.href, host);
  }

  /**
   * Classify a click by its whole destination chain. This is the core upgrade: a
   * link that *looks* harmless but unwraps to an ad host is caught here, and a
   * genuine cross-site link is only ever an "ask", never a silent block.
   *
   * @returns {{action, reason, url, host, nextUrl, chain, viaAd, unwrapped}}
   */
  function classifyClick(raw, cfg, currentHref) {
    cfg = cfg || {};
    if (cfg.enabled === false) return Object.assign(decision('allow', 'disabled'), { chain: [] });

    const dest = effectiveDestination(raw, currentHref);
    const out = classifyTarget(dest.final, cfg, currentHref);
    const result = Object.assign({}, out, {
      chain: dest.hosts,
      viaAd: dest.viaAd,
      viaTracker: dest.viaTracker,
      viaRedirector: dest.viaRedirector,
      unwrapped: dest.unwrapped,
      original: String(raw == null ? '' : raw)
    });

    // A chain that passes through an actual ad NETWORK is the real thing we want to
    // stop. A pure gateway (adf.ly, …) whose final destination is a normal site is
    // the classic "unwrap and go direct" case and must be allowed — that is the
    // whole point of peeling the wrapper.
    if (dest.viaAd) {
      if (result.action !== 'block') {
        result.action = 'block';
        result.reason = 'known-ad';
      }
    }

    return result;
  }

  /**
   * Pop-ups are only stopped when genuinely hostile: a known ad host, an automatic
   * (no gesture) window, or a strict-mode non-allowlisted host. Same-origin and
   * same-site windows are always fine.
   */
  function classifyPopup(raw, cfg, currentHref, opts) {
    cfg = cfg || {};
    opts = opts || {};
    if (cfg.enabled === false) return decision('allow', 'disabled');
    if (cfg.blockPopups === false) return decision('allow', 'popups-off');

    const value = String(raw == null ? '' : raw).trim();
    const userActivated = opts.userActivated === true;

    const target = (value === '' ? 'about:blank' : value);
    const u = toURL(target, currentHref);
    if (!isHttpURL(u)) {
      if (!value || value === 'about:blank') {
        return userActivated
          ? decision('allow', 'blank-gesture', 'about:blank')
          : decision('block', 'blank-auto', 'about:blank');
      }
      if (u && (u.protocol === 'blob:' || u.protocol === 'data:')) {
        return userActivated
          ? decision('allow', 'blob-gesture', target)
          : decision('block', 'scheme:' + u.protocol, target);
      }
      return decision('block', 'scheme:' + (u ? u.protocol : ''), target);
    }

    const host = u.hostname.toLowerCase();

    // CAPTCHA windows (hCaptcha / Turnstile pop-ups) are part of a login flow.
    if (cfg.enabled !== false && cfg.guardBotChecks !== false && isBotCheckUrl(u.href)) {
      return decision('allow', 'bot-check', u.href, host);
    }

    const forbidden = isForbiddenHost(host, cfg);
    if (forbidden) return decision('block', forbidden, u.href, host);

    const current = toURL(currentHref);
    if (isHttpURL(current)) {
      if (current.origin === u.origin) return decision('allow', 'same-origin', u.href, host);
      if (sameSite(current.hostname, host)) return decision('allow', 'same-site', u.href, host);
    }
    if (matchAny(host, cfg.allowlist)) return decision('allow', 'allowlist', u.href, host);
    if (isSafePopupHint(host)) return decision('allow', 'safe-popup', u.href, host);

    if (!userActivated) return decision('block', 'auto-popup', u.href, host);

    if (cfg.allowWhitelistedPopups === true) {
      return decision('block', 'popup-strict', u.href, host);
    }
    return decision('allow', 'user-gesture', u.href, host);
  }

  /**
   * Decide what to do with a committed top-level navigation.
   *
   * Modes:
   *  - `ad`    — only forbid ad/redirector/blocklisted hosts (conservative).
   *  - `smart` — (default in v4) forbid ad hosts AND stop a cross-site hop the
   *              user did not intend: one that follows no gesture, or follows a
   *              gesture but lands somewhere other than the clicked link.
   *  - `all`   — stop every cross-site hop the user did not start explicitly.
   *  - `off`   — allow everything.
   *
   * An explicit user approval (`input.approved`) is always honoured first, even
   * for a forbidden host — that is the v3 "I allow it and it still blocks" fix.
   *
   * @param {object} input
   *   { fromUrl, toUrl, transitionType, transitionQualifiers, approved, isNewTab,
   *     gestureAgeMs, gestureHost }
   */
  function classifyNavigation(input, cfg) {
    cfg = cfg || {};
    input = input || {};
    const mode = cfg.navGuardMode || 'smart';

    if (cfg.enabled === false || cfg.guardNavigation === false || mode === 'off') {
      return decision('allow', 'disabled');
    }

    const toUrl = String(input.toUrl || '');
    const fromUrl = String(input.fromUrl || '');
    if (!/^https?:/i.test(toUrl)) return decision('allow', 'non-http', toUrl);

    const toHost = hostOf(toUrl);

    // 1. The user's explicit choice always wins.
    if (input.approved === true) return decision('allow', 'approved', toUrl, toHost);

    // 1b. Human-verification flows are always let through.
    //
    //     This is the Cloudflare bug: a site hands the tab to
    //     challenges.cloudflare.com (“verify you are human”), the challenge
    //     succeeds, and the challenge then redirects to the real page. That exit
    //     hop is cross-site and has no click gesture, so it used to be classified
    //     as a hijack and bounced — the user saw the redirect swallowed and was
    //     never asked anything. Both directions of the flow are exempt.
    if (cfg.guardBotChecks !== false && !isForbiddenHost(toHost, cfg) &&
        (isBotCheckUrl(toUrl) || isBotCheckUrl(fromUrl))) {
      return decision('allow', 'bot-check', toUrl, toHost);
    }

    // 2. Non-http or no previous page: only forbid ad hosts, allow the rest.
    if (input.isNewTab === true || !/^https?:/i.test(fromUrl)) {
      const f = isForbiddenHost(toHost, cfg);
      if (f) return decision('block', f, toUrl, toHost);
      return decision('allow', 'no-previous', toUrl, toHost);
    }

    // 3. Same site: never a cross-site hijack.
    if (sameSite(hostOf(fromUrl), toHost)) return decision('allow', 'same-site', toUrl, toHost);

    // 4. Allowlist / safe hosts.
    if (matchAny(toHost, cfg.allowlist)) return decision('allow', 'allowlist', toUrl, toHost);
    if (isSafePopupHint(toHost)) return decision('allow', 'safe-host', toUrl, toHost);

    // 5. Forbidden hosts are stopped in every mode except off.
    const forbidden = isForbiddenHost(toHost, cfg);
    if (forbidden) return decision('block', forbidden, toUrl, toHost);

    // 6. Trusted, user-meaningful transitions are never a hijack.
    const type = String(input.transitionType || '');
    if (TRUSTED_TRANSITIONS.has(type)) return decision('allow', 'trusted-transition', toUrl, toHost);

    const quals = input.transitionQualifiers;
    if (Array.isArray(quals) && quals.indexOf('forward_back') !== -1) {
      return decision('allow', 'forward-back', toUrl, toHost);
    }

    if (mode === 'ad') return decision('allow', 'ad-mode', toUrl, toHost);

    // ---- gesture-aware modes ('smart' and 'all') ----
    const age = Number(input.gestureAgeMs);
    const recentGesture = !isNaN(age) && age >= 0 && age < 5000;
    const gestureHost = input.gestureHost ? normalizeHost(input.gestureHost) : '';

    if (recentGesture) {
      // The user clicked something. If we know exactly where the click pointed,
      // a hop that lands there is intended; a hop that diverges is a hijack.
      if (gestureHost) {
        if (sameSite(gestureHost, toHost)) {
          return decision('allow', 'click-matched', toUrl, toHost);
        }
        return decision('ask', 'click-diverged', toUrl, toHost);
      }
      // A click on an element we could not resolve (a scripted button/div). A
      // same-site hop is fine; a cross-site hop right after a click is exactly
      // the "button ships you to an advertiser" case — ask, do not silently allow.
      return decision('ask', 'click-cross-site', toUrl, toHost);
    }

    // No gesture at all: a script, timer or server 30x moved the tab.
    if (mode === 'smart') return decision('ask', 'auto-redirect', toUrl, toHost);
    return decision('block', 'strict-redirect', toUrl, toHost);
  }

  /** Rewrite a wrapper link to its direct destination when that destination is safe. */
  function sanitizeHref(raw, cfg, currentHref) {
    const dest = effectiveDestination(raw, currentHref);
    if (dest.unwrapped && dest.final !== String(raw)) {
      const d = classifyTarget(dest.final, cfg, currentHref);
      return d.action === 'allow' ? dest.final : null;
    }
    return String(raw);
  }

  /** Does a navigation need the user's blessing? */
  function needsPrompt(raw, cfg, currentHref) {
    return classifyTarget(raw, cfg, currentHref).action === 'ask';
  }

  return {
    // knowledge
    BOT_CHECK_HOSTS: BOT_CHECK_HOSTS,
    BOT_CHECK_PATH_RE: BOT_CHECK_PATH_RE,
    BOT_CHECK_TITLE_RE: BOT_CHECK_TITLE_RE,
    STRONG_REDIRECT_KEYS: STRONG_REDIRECT_KEYS,
    WEAK_REDIRECT_KEYS: WEAK_REDIRECT_KEYS,
    KNOWN_AD_HOSTS: KNOWN_AD_HOSTS,
    KNOWN_REDIRECTORS: KNOWN_REDIRECTORS,
    KNOWN_SHORTENERS: KNOWN_SHORTENERS,
    TRACKER_HOSTS: TRACKER_HOSTS,
    POPUP_SAFE_HINT: POPUP_SAFE_HINT,
    TRUSTED_TRANSITIONS: TRUSTED_TRANSITIONS,
    // hosts
    normalizeHost: normalizeHost,
    hostMatches: hostMatches,
    matchAny: matchAny,
    toURL: toURL,
    isHttpURL: isHttpURL,
    isHttpUrlString: isHttpUrlString,
    hostOf: hostOf,
    registrableDomain: registrableDomain,
    sameSite: sameSite,
    isKnownAdHost: isKnownAdHost,
    isKnownRedirector: isKnownRedirector,
    isKnownShortener: isKnownShortener,
    isKnownTracker: isKnownTracker,
    isSafePopupHint: isSafePopupHint,
    isBotCheckUrl: isBotCheckUrl,
    isForbiddenHost: isForbiddenHost,
    // redirects
    looksLikeAbsoluteUrl: looksLikeAbsoluteUrl,
    decodeRedirect: decodeRedirect,
    effectiveDestination: effectiveDestination,
    // decisions
    classifyTarget: classifyTarget,
    classifyClick: classifyClick,
    classifyPopup: classifyPopup,
    classifyNavigation: classifyNavigation,
    sanitizeHref: sanitizeHref,
    needsPrompt: needsPrompt
  };
});
