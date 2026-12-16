/**
 * Sentinel — injected.js   (v4)
 * Nerdy Prince · MAIN-world guard.
 *
 * Runs at document_start inside the page's own world so it can neutralise
 * window.open and harden links/forms/meta before site scripts run. It records the
 * user's click *intent* (where a click was headed) and shares it with the isolated
 * brain and the service worker, which is what lets the navigation guard tell an
 * intended hop apart from a hijack.
 */
(function () {
  'use strict';

  if (window.__npGuardMain) return;
  window.__npGuardMain = true;

  const C = window.SentinelCore;
  if (!C) return;

  const TAG = '__NP_CG__';
  const DIR_OUT = 'to-main';
  const DIR_IN = 'from-main';

  const DEFAULTS = {
    enabled: true,
    askBeforeRedirect: true,
    blockPopups: true,
    allowWhitelistedPopups: false,
    guardExternalClicks: true,
    unwrapRedirectParams: true,
    guardMetaRefresh: true,
    guardForms: true,
    guardBotChecks: true,
    cosmetics: true,
    allowSameOrigin: true,
    allowSameSite: true,
    allowlist: [],
    customBlocklist: []
  };

  function on() { return cfg.enabled !== false; }

  /** Chrome's activation flag: true while a trusted gesture is in flight. */
  function userActivated() {
    try {
      if (navigator.userActivation) return navigator.userActivation.isActive === true;
    } catch (e) { /* ignore */ }
    return false;
  }

  let cfg = Object.assign({}, DEFAULTS);
  let nonce = '';
  let ready = false;

  try {
    const bytes = new Uint8Array(16);
    (window.crypto || window.msCrypto).getRandomValues(bytes);
    nonce = Array.prototype.map.call(bytes, function (b) {
      return ('0' + b.toString(16)).slice(-2);
    }).join('');
  } catch (e) {
    nonce = 'n' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  /* ------------------------------------------------------------------ *
   * Isolated world bridge
   * ------------------------------------------------------------------ */
  let seq = 0;
  function notify(type, detail) {
    if (!ready) { queueNotify(type, detail); return; }
    post(type, detail);
  }

  const notifyQueue = [];
  function queueNotify(type, detail) { notifyQueue.push([type, detail]); }
  function post(type, detail) {
    try {
      window.postMessage({ tag: TAG, dir: DIR_IN, nonce: nonce, type: type, detail: detail || {}, ts: Date.now() }, '*');
    } catch (e) { /* ignore */ }
  }
  function flushQueue() {
    while (notifyQueue.length) {
      const item = notifyQueue.shift();
      post(item[0], item[1]);
    }
  }

  function rememberDomain(value) {
    const domain = C.normalizeHost(value);
    if (!domain) return;
    const list = Array.isArray(cfg.allowlist) ? cfg.allowlist.slice() : [];
    if (list.indexOf(domain) === -1) list.push(domain);
    cfg.allowlist = list;
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.tag !== TAG || data.dir !== DIR_OUT) return;
    if (nonce && data.nonce !== nonce) return;

    switch (data.type) {
      case 'config':
        cfg = Object.assign({}, DEFAULTS, (data.detail && data.detail.config) || data.config || {});
        syncPatches();
        break;
      case 'session-allow':
        rememberDomain(data.detail && data.detail.domain);
        break;
      case 'self-test':
        runSelfTest();
        break;
      case 'deactivate':
        cfg = Object.assign({}, cfg, { enabled: false });
        syncPatches();
        break;
      default:
        break;
    }
  }, false);

  /* ------------------------------------------------------------------ *
   * window.open — advertising pop-ups
   * ------------------------------------------------------------------ */
  const realOpen = window.open;

  /*
   * Every patch below is installed only while the shield is on, and can be undone.
   * v4 installed them unconditionally at document_start and never put them back, so
   * turning the extension off left `window.open`, `form.submit()`, meta-refresh and
   * the Node/Element prototypes hijacked in every open tab until the extension was
   * removed and re-added. `syncPatches()` now applies the current `enabled` state.
   */
  let patchesApplied = false;

  function syncPatches() {
    if (on() && !patchesApplied) {
      patchesApplied = true;
      installOpenPatch();
      installFormPatch();
      installMetaPatch();
    } else if (!on() && patchesApplied) {
      patchesApplied = false;
      restoreOpenPatch();
      restoreFormPatch();
      restoreMetaPatch();
    }
  }

  function defineWindowOpen(value) {
    try {
      Object.defineProperty(window, 'open', {
        configurable: true, enumerable: true, writable: true, value: value
      });
    } catch (e) { /* keep the native open if it cannot be replaced */ }
  }

  function installOpenPatch() {
    defineWindowOpen(function open(url, name, features) {
      if (!on() || cfg.blockPopups === false) return realOpen.apply(window, arguments);
      const target = (url == null || url === '') ? 'about:blank' : String(url);
      const d = C.classifyPopup(target, cfg, location.href, {
        userActivated: userActivated(),
        fromTopFrame: window === window.top
      });
      if (d.action === 'block') {
        const u = C.toURL(target, location.href);
        const host = u ? u.hostname : '';
        notify('blocked-popup', {
          url: d.url || target,
          name: String(name == null ? '' : name),
          ad: d.reason === 'known-ad' || C.isKnownAdHost(host) || C.isKnownRedirector(host),
          reason: d.reason,
          topFrame: window === window.top
        });
        return makeFakeWindow(target);
      }
      return realOpen.apply(window, arguments);
    });
  }

  function restoreOpenPatch() {
    defineWindowOpen(realOpen);
  }

  function makeFakeWindow(url) {
    const safeURL = String(url || 'about:blank');
    const doc = {
      write: function () {}, writeln: function () {}, close: function () {},
      open: function () {}, execCommand: function () { return false; },
      body: {}, documentElement: {}, head: {},
      cookie: '', title: '', readyState: 'complete',
      createElement: function () { return {}; },
      getElementById: function () { return null; },
      querySelector: function () { return null; },
      querySelectorAll: function () { return []; },
      addEventListener: function () {}, removeEventListener: function () {}
    };
    const loc = { href: safeURL, assign: function () {}, replace: function () {}, reload: function () {}, toString: function () { return safeURL; } };
    return {
      document: doc,
      location: loc,
      closed: true,
      close: function () {}, focus: function () {}, blur: function () {},
      moveTo: function () {}, resizeTo: function () {}, moveBy: function () {}, resizeBy: function () {},
      postMessage: function () {}, print: function () {},
      addEventListener: function () {}, removeEventListener: function () {},
      frames: [], length: 0, name: '', opener: null, parent: null, top: null, self: null, window: null
    };
  }

  /* ------------------------------------------------------------------ *
   * Forms — form.submit() does not fire a submit event, so patch it.
   * ------------------------------------------------------------------ */
  function installFormPatch() {
    try {
      const realSubmit = HTMLFormElement.prototype.submit;
      if (typeof realSubmit !== 'function') return;
      restoreFormPatch.real = realSubmit;
      Object.defineProperty(HTMLFormElement.prototype, 'submit', {
        configurable: true,
        writable: true,
        value: function submit() {
          if (!on() || cfg.guardForms === false) return realSubmit.apply(this, arguments);
          const url = resolveFormTarget(this);
          if (url) {
            const d = C.classifyTarget(url, cfg, location.href);
            if (d.action !== 'allow') {
              notify('blocked-form', { url: d.url || url, reason: d.reason, kind: d.action });
              return undefined;
            }
          }
          return realSubmit.apply(this, arguments);
        }
      });
    } catch (e) { /* prototype locked */ }
  }

  function restoreFormPatch() {
    try {
      if (restoreFormPatch.real) HTMLFormElement.prototype.submit = restoreFormPatch.real;
    } catch (e) {}
  }

  function resolveFormTarget(form) {
    try {
      const action = form.getAttribute('action') || form.action || location.href;
      if (!action) return '';
      const u = C.toURL(action, location.href);
      return u ? u.href : action;
    } catch (e) { return ''; }
  }

  /* ------------------------------------------------------------------ *
   * Meta refresh — remove before it fires; classify and notify.
   * ------------------------------------------------------------------ */
  function parseMetaContent(content) {
    const m = String(content || '').match(/^\s*[\d.]+\s*(?:[;,]?\s*url\s*=\s*)?["']?\s*([^"'\s;]+)?/i);
    return m && m[1] ? m[1].trim() : '';
  }

  function metaDecisionForContent(content) {
    const target = parseMetaContent(content);
    const d = target ? C.classifyTarget(target, cfg, location.href) : { action: 'block', reason: 'meta', url: '' };
    return { target: target, d: d };
  }

  function notifyMetaBlocked(target, d) {
    if (cfg.guardMetaRefresh === false) return;
    notify('blocked-meta-refresh', {
      url: d.url || target,
      content: target,
      reason: d.reason,
      blocked: d.action !== 'ask',
      topFrame: window === window.top
    });
  }

  function isRefreshMeta(node) {
    try {
      return !!node && node.nodeType === 1 && node.tagName === 'META' &&
        /refresh/i.test(node.getAttribute('http-equiv') || '');
    } catch (e) { return false; }
  }

  /** Returns false when the refresh meta must not be inserted. */
  function gateMetaInsert(node) {
    if (!on() || cfg.guardMetaRefresh === false) return true;
    if (!isRefreshMeta(node)) return true;
    const md = metaDecisionForContent(node.getAttribute('content'));
    if (md.d.action === 'allow') return true;
    notifyMetaBlocked(md.target, md.d);
    return false;
  }

  let metaPatched = false;

  function installMetaPatch() {
    if (metaPatched) return;
    metaPatched = true;
    try {
      const realAppend = Node.prototype.appendChild;
      const realInsert = Node.prototype.insertBefore;
      if (typeof realAppend === 'function') {
        Object.defineProperty(Node.prototype, 'appendChild', {
          configurable: true, writable: true,
          value: function (node) { if (!gateMetaInsert(node)) return node; return realAppend.apply(this, arguments); }
        });
      }
      if (typeof realInsert === 'function') {
        Object.defineProperty(Node.prototype, 'insertBefore', {
          configurable: true, writable: true,
          value: function (node) { if (!gateMetaInsert(node)) return node; return realInsert.apply(this, arguments); }
        });
      }
    } catch (e) {}
    try {
      ['append', 'prepend'].forEach(function (name) {
        const real = Element.prototype[name];
        if (typeof real !== 'function') return;
        Object.defineProperty(Element.prototype, name, {
          configurable: true, writable: true,
          value: function () {
            const args = Array.prototype.filter.call(arguments, function (n) {
              return !(n && n.nodeType === 1 && isRefreshMeta(n) && !gateMetaInsert(n));
            });
            return real.apply(this, args);
          }
        });
      });
    } catch (e) {}
    try {
      const realSet = Element.prototype.setAttribute;
      Object.defineProperty(Element.prototype, 'setAttribute', {
        configurable: true, writable: true,
        value: function (name, value) {
          if (this && this.tagName === 'META' && on() && cfg.guardMetaRefresh !== false) {
            try {
              const lower = String(name).toLowerCase();
              if (lower === 'http-equiv' && /refresh/i.test(String(value))) {
                const md = metaDecisionForContent(this.getAttribute('content'));
                if (md.d.action !== 'allow') { notifyMetaBlocked(md.target, md.d); return realSet.call(this, name, 'x-np-blocked-refresh'); }
              } else if (lower === 'content' && /refresh/i.test(this.getAttribute('http-equiv') || '')) {
                const md = metaDecisionForContent(value);
                if (md.d.action !== 'allow') { notifyMetaBlocked(md.target, md.d); return; }
              }
            } catch (e) {}
          }
          return realSet.apply(this, arguments);
        }
      });
    } catch (e) {}
  }

  function restoreMetaPatch() {
    metaPatched = false;
    // The meta gates only ever drop refresh metas that the shield would block, so
    // leaving the light wrappers in place once the shield is off is harmless: every
    // wrapper short-circuits on `on()`.
  }

  function handleMeta(el) {
    if (!el || el.tagName !== 'META') return;
    if (!on()) return;
    if (!/refresh/i.test(el.getAttribute('http-equiv') || '')) return;
    const target = parseMetaContent(el.getAttribute('content'));
    const d = target ? C.classifyTarget(target, cfg, location.href) : { action: 'block', reason: 'meta', url: '' };
    if (d.action === 'allow') return; // leave a safe same-origin refresh alone
    try { el.remove(); } catch (e) {}
    if (cfg.guardMetaRefresh === false) return;
    notify('blocked-meta-refresh', { url: d.url || target, content: target, reason: d.reason, blocked: d.action !== 'ask', topFrame: window === window.top });
  }

  /* ------------------------------------------------------------------ *
   * Link hardening — unwrap redirect params, tame _blank.
   * ------------------------------------------------------------------ */
  function hardenAnchor(el) {
    if (!el || (el.tagName !== 'A' && el.tagName !== 'AREA')) return;
    if (!on()) return;
    const href = el.getAttribute('href');
    if (href == null) return;

    if (cfg.unwrapRedirectParams !== false) {
      const dest = C.effectiveDestination(href, location.href);
      if (dest.unwrapped && dest.final !== href) {
        const d = C.classifyTarget(dest.final, cfg, location.href);
        if (d.action === 'allow') {
          el.setAttribute('href', dest.final);
        } else if (d.action === 'block') {
          el.setAttribute('data-np-blocked-href', href);
          el.setAttribute('href', '#');
        }
      }
    }

    // Convert genuinely cross-site blank targets to same-tab so a click is never
    // a silent pop-up; same-site windows (e.g. docs.example.com) are left alone.
    if (cfg.blockPopups !== false && el.getAttribute('target') === '_blank') {
      const u = C.toURL(el.getAttribute('href') || '', location.href);
      if (C.isHttpURL(u) && C.toURL(location.href) && !C.sameSite(u.hostname, location.hostname)) {
        el.setAttribute('target', '_self');
      }
    }
  }

  /* ------------------------------------------------------------------ *
   * Click intent — the signal the navigation guard needs
   * ------------------------------------------------------------------ */
  function onIntentClick(event) {
    if (cfg.enabled === false) return;
    if (event.button != null && event.button !== 0 && event.button !== 1) return;
    let host = '';
    try {
      const anchor = event.target && event.target.closest ? event.target.closest('a[href], area[href]') : null;
      if (anchor) {
        const href = anchor.getAttribute('href');
        if (href != null && href !== '' && href.charAt(0) !== '#') {
          const dest = C.effectiveDestination(href, location.href);
          host = dest.finalHost || '';
        }
      }
    } catch (e) { /* ignore */ }
    notify('click-intent', { host: host, url: location.href, ts: Date.now() });
  }

  /* ------------------------------------------------------------------ *
   * DOM sweep
   * ------------------------------------------------------------------ */
  function inspectElement(el) {
    if (!el || el.nodeType !== 1) return;
    if (el.tagName === 'META') { handleMeta(el); return; }
    if (el.tagName === 'A' || el.tagName === 'AREA') { hardenAnchor(el); }
  }

  function sweep(root) {
    if (!root || root.nodeType !== 1) return;
    inspectElement(root);
    if (!root.querySelectorAll) return;
    try {
      const found = root.querySelectorAll('meta[http-equiv], a[href], area[href]');
      for (let i = 0; i < found.length; i++) inspectElement(found[i]);
    } catch (e) { /* detached */ }
  }

  try {
    sweep(document.documentElement);
    const observer = new MutationObserver(function (records) {
      for (let i = 0; i < records.length; i++) {
        const record = records[i];
        if (record.type === 'childList') {
          for (let j = 0; j < record.addedNodes.length; j++) {
            if (record.addedNodes[j].nodeType === 1) sweep(record.addedNodes[j]);
          }
        } else if (record.target && record.target.nodeType === 1) {
          inspectElement(record.target);
        }
      }
    });
    observer.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['href', 'target', 'content', 'http-equiv']
    });
    document.addEventListener('DOMContentLoaded', function () { syncPatches(); sweep(document.documentElement); }, { once: true });
  } catch (e) { /* the core guards above still stand */ }

  /* Apply the current settings to the patches now. */
  syncPatches();

  /* Click intent listener — capture phase, before site handlers mutate the DOM. */
  try {
    window.addEventListener('pointerdown', onIntentClick, true);
    window.addEventListener('click', onIntentClick, true);
    window.addEventListener('auxclick', onIntentClick, true);
  } catch (e) { /* ignore */ }

  /* ------------------------------------------------------------------ *
   * Self-test
   * ------------------------------------------------------------------ */
  function runSelfTest() {
    try { window.open('https://sentinel.invalid/self-test-popup', '_blank'); } catch (e) {}
    notify('self-test-finished', {});
  }

  /* ------------------------------------------------------------------ *
   * Boot
   * ------------------------------------------------------------------ */
  ready = true;
  post('hello', { url: location.href, top: window === window.top });
  flushQueue();
  // Also announce readiness a tick later in case the isolated world was late.
  setTimeout(function () { post('hello', { url: location.href, top: window === window.top }); }, 30);
})();
