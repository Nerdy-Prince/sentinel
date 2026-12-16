/**
 * Sentinel — service_worker.js   (v4)
 * Nerdy Prince · settings, statistics, declarativeNetRequest and the tab-level
 * navigation guard.
 *
 * Two v4 fixes live here:
 *
 *  • Approvals are by **chain / host set with a time window**, not by exact URL.
 *    A site that replays `start → tracking → final` is approved *once* and stops
 *    being blocked — the v3 loop ("I allow it and it blocks me again") is gone.
 *  • The guard reacts to what the user intended. It knows the host a click was
 *    headed to (forwarded from the page) and the transition type, so a button
 *    that ships the tab somewhere else right after a click is caught, while a
 *    legitimate same-site hop or a robot-check redirect is left alone.
 */
'use strict';

importScripts('guard-core.js');

const DEFAULT_STATS = {
  redirects: 0, popups: 0, links: 0, meta: 0, forms: 0,
  overlays: 0, prompts: 0, ads: 0, hijacks: 0
};

const DEFAULTS = {
  enabled: true,
  askBeforeRedirect: true,
  blockPopups: true,
  allowWhitelistedPopups: false,
  guardExternalClicks: true,
  unwrapRedirectParams: true,
  guardMetaRefresh: true,
  guardForms: true,
  guardOverlays: true,
  cosmetics: true,
  guardNavigation: true,
  guardBotChecks: true,
  navGuardMode: 'smart',        // 'smart' (recommended) | 'ad' | 'all' | 'off'
  allowSameOrigin: true,
  allowSameSite: true,
  allowlist: [],
  customBlocklist: [],
  countdownSeconds: 14,
  schemaVersion: 4
};

const SCHEMA_VERSION = 4;

const RESOURCE_TYPES = [
  'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'media', 'websocket', 'other'
];

const STATIC_RULESET = 'ad_resources';
const MAX_LOG = 100;
const APPROVAL_TTL = 12000;   // how long an approval stays valid
const GESTURE_TTL = 5000;     // how long a click counts as "recent"

let settings = Object.assign({}, DEFAULTS);
let stats = Object.assign({}, DEFAULT_STATS);
let blockedLog = [];
let flushTimer = null;
/* tabId -> [timerId,...] — delayed re-delivery of an unanswered ask */
const askRetries = new Map();
/* Debounce so a burst of storage writes applies once. */
let applyTimer = null;

/* tabId -> { lastGood, chain:[], blockCount, blockAt } */
const tabState = new Map();
/* tabId -> { urls:Set<string>, hosts:Set<string>, until:number } */
const approvals = new Map();
/* tabId -> { host:string, at:number, url:string } */
const gesture = new Map();
/* tabId -> pending ask payload for the next page-ready */
const pendingAsk = new Map();

/* -------------------------------------------------------------------- *
 * Helpers
 * -------------------------------------------------------------------- */
function C() { return self.SentinelCore; }

function normalizeDomain(input) {
  if (!input) return '';
  let s = String(input).trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  s = s.split(/[\/?#@:]/)[0];
  return s.replace(/^\.+/, '').replace(/^www\./, '');
}

function cleanDomainList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  list.forEach(function (item) {
    const d = normalizeDomain(item);
    if (d && out.indexOf(d) === -1) out.push(d);
  });
  return out;
}

function statKeyFor(kind) {
  switch (kind) {
    case 'blocked-redirect':
    case 'ad-redirect': return 'redirects';
    case 'blocked-popup': return 'popups';
    case 'blocked-link':
    case 'blocked-external-click': return 'links';
    case 'blocked-meta-refresh': return 'meta';
    case 'blocked-form': return 'forms';
    case 'blocked-overlay': return 'overlays';
    case 'prompt-redirect': return 'prompts';
    case 'blocked-ad': return 'ads';
    case 'blocked-hijack': return 'hijacks';
    default: return null;
  }
}

/* -------------------------------------------------------------------- *
 * Persistence
 * -------------------------------------------------------------------- */
async function loadState() {
  const result = await chrome.storage.local.get({ settings: DEFAULTS, stats: DEFAULT_STATS, blockedLog: [] });
  const stored = result.settings || {};
  settings = Object.assign({}, DEFAULTS, stored);
  if ((Number(stored.schemaVersion) || 0) < SCHEMA_VERSION) {
    // v4 introduces the precise "smart" mode and chain approvals. Existing users
    // keep their lists; the mode is aligned to the safe default once.
    if (!stored.navGuardMode || stored.navGuardMode === 'ad') settings.navGuardMode = DEFAULTS.navGuardMode;
    settings.schemaVersion = SCHEMA_VERSION;
    await chrome.storage.local.set({ settings: settings }).catch(function () {});
  }
  settings.allowlist = cleanDomainList(settings.allowlist);
  settings.customBlocklist = cleanDomainList(settings.customBlocklist);
  stats = Object.assign({}, DEFAULT_STATS, result.stats || {});
  blockedLog = Array.isArray(result.blockedLog) ? result.blockedLog.slice(0, MAX_LOG) : [];
  await applyAll();
  updateBadge();
}

/*
 * React to settings written anywhere — most importantly by `chrome.storage.onChanged`
 * from another extension context (e.g. the options page) or by a `storage.local.set`
 * the popup made directly. Without this, an open page kept the settings it booted with
 * until the whole extension was reloaded, which is exactly the reported "the settings
 * only take effect after I remove and re-add the extension" bug.
 */
async function onStorageChanged(changes, area) {
  if (area !== 'local' || !changes || !changes.settings) return;
  const stored = changes.settings.newValue;
  if (!stored) return;
  settings = Object.assign({}, DEFAULTS, stored);
  settings.allowlist = cleanDomainList(settings.allowlist);
  settings.customBlocklist = cleanDomainList(settings.customBlocklist);
  await applyAll();
  updateBadge();
  await broadcastSettings();
}

try { chrome.storage.onChanged.addListener(function (changes, area) { onStorageChanged(changes, area).catch(function () {}); }); } catch (e) {}

async function saveSettings() {
  await chrome.storage.local.set({ settings: settings });
  await applyAll();
  await broadcastSettings();
}

/** Cancel any pending re-delivery of an ask for a tab. */
function clearAskRetries(tabId) {
  const timers = askRetries.get(tabId);
  if (!timers) return;
  timers.forEach(function (t) { clearTimeout(t); });
  askRetries.delete(tabId);
}

/**
 * Deliver the approval question for a stopped navigation to the page.
 *
 * Retried a few times because the content script may not be ready yet (it can be
 * mid-load, or the page can be restored from the bfcache without a fresh boot).
 * Every attempt is an explicit question; we never fall through to a silent block.
 */
function deliverAsk(tabId, payload) {
  clearAskRetries(tabId);
  const timers = [];
  const fire = function () {
    chrome.tabs.sendMessage(tabId, {
      type: 'ask-navigation',
      url: payload.url,
      reason: payload.reason,
      host: payload.host,
      kind: 'navigation-guard'
    }, function () { /* read chrome.runtime.lastError to keep the channel quiet */ });
  };
  fire();
  [400, 1200, 2600].forEach(function (delay) {
    timers.push(setTimeout(fire, delay));
  });
  askRetries.set(tabId, timers);
}

function updateBadge() {
  const total = Object.keys(stats).reduce(function (s, k) { return s + (Number(stats[k]) || 0); }, 0);
  chrome.action.setBadgeText({ text: total > 0 ? String(total > 999 ? '999+' : total) : '' }).catch(function () {});
  chrome.action.setBadgeBackgroundColor({ color: '#34d3a6' }).catch(function () {});
}

function scheduleStatsFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(function () {
    flushTimer = null;
    chrome.storage.local.set({ stats: stats, blockedLog: blockedLog }).catch(function () {});
    updateBadge();
  }, 350);
}

function recordBlock(kind) {
  const key = statKeyFor(kind);
  if (!key) return;
  stats[key] = (Number(stats[key]) || 0) + 1;
  scheduleStatsFlush();
}

function logBlocked(entry) {
  blockedLog.unshift({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    time: Date.now(),
    kind: entry.kind || 'redirect',
    url: String(entry.url || ''),
    host: String(entry.host || '')
  });
  if (blockedLog.length > MAX_LOG) blockedLog.length = MAX_LOG;
  scheduleStatsFlush();
}

/* -------------------------------------------------------------------- *
 * declarativeNetRequest
 * -------------------------------------------------------------------- */
async function applyAll() {
  try {
    const enabled = settings.enabled !== false;
    await chrome.declarativeNetRequest.updateEnabledRulesets({
      enableRulesetIds: enabled ? [STATIC_RULESET] : [],
      disableRulesetIds: enabled ? [] : [STATIC_RULESET]
    });
  } catch (e) { /* ruleset unavailable */ }
  await applyDynamicRules();
}

async function applyDynamicRules() {
  try {
    const existing = await chrome.declarativeNetRequest.getDynamicRules();
    const removeRuleIds = existing.map(function (r) { return r.id; });
    const rules = [];

    settings.allowlist.forEach(function (domain, index) {
      rules.push({
        id: 100000 + index,
        priority: 200,
        action: { type: 'allow' },
        condition: { urlFilter: '||' + domain + '^', resourceTypes: RESOURCE_TYPES }
      });
    });

    settings.customBlocklist.forEach(function (domain, index) {
      rules.push({
        id: 200000 + index,
        priority: 100,
        action: { type: 'block' },
        condition: { urlFilter: '||' + domain + '^', resourceTypes: RESOURCE_TYPES }
      });
    });

    // Also allowlist the main-frame navigation to an allowlisted domain so an
    // approved hop is never eaten by a static block rule.
    settings.allowlist.forEach(function (domain, index) {
      rules.push({
        id: 300000 + index,
        priority: 300,
        action: { type: 'allow' },
        condition: { urlFilter: '||' + domain + '^', resourceTypes: ['main_frame'] }
      });
    });

    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: removeRuleIds, addRules: rules });
  } catch (e) { /* DNR unavailable */ }
}

async function broadcastSettings() {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id) continue;
      chrome.tabs.sendMessage(tab.id, { type: 'settings-updated', settings: settings }).catch(function () {});
    }
  } catch (e) {}
}

/** Explicitly tell every content script to engage or fully stand down. */
async function broadcastToggle(enabled) {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id) continue;
      chrome.tabs.sendMessage(tab.id, { type: enabled ? 'activate' : 'deactivate', settings: settings }).catch(function () {});
    }
  } catch (e) {}
}

/* -------------------------------------------------------------------- *
 * Approvals (chain-based)
 * -------------------------------------------------------------------- */
function grantApproval(tabId, url, chain) {
  const set = approvals.get(tabId) || { urls: new Set(), hosts: new Set(), until: 0 };
  set.urls.add(String(url));
  set.hosts.add(C().hostOf(url));
  if (Array.isArray(chain)) chain.forEach(function (h) { if (h) set.hosts.add(String(h)); });
  set.until = Date.now() + APPROVAL_TTL;
  approvals.set(tabId, set);
}

function isApproved(tabId, url) {
  const set = approvals.get(tabId);
  if (!set || Date.now() > set.until) { approvals.delete(tabId); return false; }
  if (set.urls.has(String(url))) return true;
  const host = C().hostOf(url);
  if (host && set.hosts.has(host)) return true;
  // same site as any approved hop
  for (const h of set.hosts) {
    if (C().sameSite(h, host)) return true;
  }
  return false;
}

/* -------------------------------------------------------------------- *
 * Navigation guard
 * -------------------------------------------------------------------- */
function rememberGood(tabId, url, fromUrl) {
  const st = tabState.get(tabId) || {};
  const chain = Array.isArray(st.chain) ? st.chain.slice() : [];
  if (fromUrl) chain.push(C().hostOf(fromUrl));
  st.lastGood = url;
  st.chain = chain.slice(-6);
  tabState.set(tabId, st);
}

function handleCommitted(details) {
  if (details.frameId !== 0) return;
  const tabId = details.tabId;
  if (tabId < 0) return;
  const url = details.url;

  const st = tabState.get(tabId) || {};
  const prev = st.lastGood;

  if (!/^https?:/i.test(url)) {
    st.lastGood = url;
    tabState.set(tabId, st);
    return;
  }

  // The user explicitly approved this hop (or its chain) a moment ago.
  if (isApproved(tabId, url)) {
    rememberGood(tabId, url, prev);
    return;
  }

  const g = gesture.get(tabId);
  const gestureAgeMs = g ? (Date.now() - g.at) : -1;
  const gestureHost = (g && gestureAgeMs < GESTURE_TTL) ? (g.host || '') : '';

  const c = C();
  const d = c ? c.classifyNavigation({
    fromUrl: prev || '',
    toUrl: url,
    transitionType: details.transitionType,
    transitionQualifiers: details.transitionQualifiers,
    approved: false,
    isNewTab: !prev || !/^https?:/i.test(prev),
    gestureAgeMs: gestureAgeMs,
    gestureHost: gestureHost
  }, settings) : { action: 'allow' };

  if (d.action === 'block') {
    blockNavigation(tabId, url, prev, d.reason);
    return;
  }

  if (d.action === 'ask') {
    askNavigation(tabId, url, prev, d.reason);
    return;
  }

  rememberGood(tabId, url, prev);
}

/**
 * A navigation the guard is unsure about: bounce the tab back to the page it was
 * on and ask the user in-page. If we cannot (no previous page), use the
 * interstitial. This never loops, because we return to a page *we* control.
 */
function askNavigation(tabId, toUrl, prev, reason) {
  const c = C();
  recordBlock(reason === 'known-ad' || reason === 'known-gateway' ? 'ad-redirect' : 'blocked-hijack');
  logBlocked({ kind: reason === 'known-ad' ? 'ad-redirect' : 'hijack', url: toUrl, host: c ? c.hostOf(toUrl) : '' });

  const payload = {
    url: toUrl,
    from: prev || '',
    reason: reason || 'auto-redirect',
    host: c ? c.hostOf(toUrl) : '',
    kind: 'navigation-guard'
  };

  if (prev && /^https?:/i.test(prev)) {
    // Park the pending ask; deliver it when the previous page signals readiness,
    // and also push it directly below so a bfcache restore (which never fires a
    // fresh page-ready) still gets the question instead of a silent swallow.
    pendingAsk.set(tabId, payload);
    chrome.tabs.update(tabId, { url: prev }).then(function () {
      deliverAsk(tabId, payload);
    }).catch(function () {
      showInterstitial(tabId, payload);
    });
  } else {
    showInterstitial(tabId, payload);
  }
}

/** Hard fallback: our own page, which a site can never loop against. */
function blockNavigation(tabId, blockedUrl, prev, reason) {
  const c = C();
  recordBlock(reason === 'known-ad' || reason === 'known-gateway' ? 'ad-redirect' : 'blocked-redirect');
  logBlocked({ kind: reason === 'known-ad' ? 'ad-redirect' : 'redirect', url: blockedUrl, host: c ? c.hostOf(blockedUrl) : '' });
  showInterstitial(tabId, {
    url: blockedUrl,
    from: prev || '',
    reason: reason === 'known-ad' || reason === 'known-gateway' ? 'ad' : 'external',
    host: c ? c.hostOf(blockedUrl) : ''
  });
}

function showInterstitial(tabId, payload) {
  const st = tabState.get(tabId) || {};
  const now = Date.now();
  if (!st.blockAt || now - st.blockAt > 4000) st.blockCount = 0;
  st.blockCount = (st.blockCount || 0) + 1;
  st.blockAt = now;
  tabState.set(tabId, st);
  // Do NOT silently drop further attempts (the old `if (st.blockCount > 6) return`):
  // that was the real "it ate my redirect and never asked" bug on challenge/thrash
  // flows. The interstitial is our own page, so re-showing it can never loop.

  let target;
  try {
    target = chrome.runtime.getURL('blocked.html') +
      '?to=' + encodeURIComponent(payload.url || '') +
      '&from=' + encodeURIComponent(payload.from || '') +
      '&reason=' + encodeURIComponent(payload.reason || 'external');
  } catch (e) { return; }
  chrome.tabs.update(tabId, { url: target }).catch(function () {});
}

/* -------------------------------------------------------------------- *
 * Lifecycle
 * -------------------------------------------------------------------- */
chrome.runtime.onInstalled.addListener(function () { loadState().catch(function () {}); });
chrome.runtime.onStartup.addListener(function () { loadState().catch(function () {}); });
loadState().catch(function () {});

try {
  chrome.webNavigation.onCommitted.addListener(handleCommitted, { url: [{ schemes: ['http', 'https'] }] });
} catch (e) { /* webNavigation unavailable */ }

chrome.tabs.onRemoved.addListener(function (tabId) {
  tabState.delete(tabId); approvals.delete(tabId); gesture.delete(tabId); pendingAsk.delete(tabId);
  clearAskRetries(tabId);
});

/* bfcache-safe: clear a tab's transient state when it navigates to a new document. */
chrome.tabs.onUpdated.addListener(function (tabId, changeInfo) {
  if (!changeInfo || !changeInfo.url) return;
  const st = tabState.get(tabId);
  if (!st) return;
  st.blockCount = 0;
  st.blockAt = 0;
});

try {
  chrome.webNavigation.onCreatedNavigationTarget.addListener(function (details) {
    // A window/tab opened by a script gets a fresh tab id; nothing to do here yet,
    // but keep the hook so pop-up chains can be traced in a future version.
    if (details && details.tabId >= 0) gesture.delete(details.tabId);
  });
} catch (e) {}

/* -------------------------------------------------------------------- *
 * Messaging
 * -------------------------------------------------------------------- */
chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (!message || typeof message.type !== 'string') return undefined;
  const tabId = sender && sender.tab ? sender.tab.id : -1;

  switch (message.type) {
    case 'blocked':
      recordBlock(message.kind);
      if (message.url) logBlocked({ kind: (message.kind || '').replace('blocked-', ''), url: message.url, host: message.host });
      return undefined;

    case 'click-intent':
      if (tabId >= 0) gesture.set(tabId, { host: normalizeDomain(message.host || ''), at: Date.now(), url: String(message.url || '') });
      return undefined;

    case 'page-ready': {
      // Deliver any pending ask to the freshly-loaded page.
      const ask = tabId >= 0 ? pendingAsk.get(tabId) : null;
      if (ask && tabId >= 0) { pendingAsk.delete(tabId); clearAskRetries(tabId); }
      sendResponse({ ask: ask || null, settings: settings });
      return undefined;
    }

    case 'approve-nav':
      if (tabId >= 0) {
        grantApproval(tabId, message.url, message.chain);
        if (message.url) rememberGood(tabId, String(message.url), '');
      }
      sendResponse({ ok: true });
      return undefined;

    case 'open-url':
      if (message.url) {
        chrome.tabs.create({ url: String(message.url) }).catch(function () {});
      }
      sendResponse({ ok: true });
      return undefined;

    case 'navigate-tab':
      if (tabId >= 0 && message.url) {
        if (message.url === '__back__') {
          chrome.tabs.goBack(tabId).catch(function () {});
        } else {
          chrome.tabs.update(tabId, { url: String(message.url) }).catch(function () {});
        }
      }
      sendResponse({ ok: true });
      return undefined;

    case 'get-state':
      sendResponse({
        settings: settings,
        stats: stats,
        blockedLog: blockedLog,
        tab: tabId >= 0 ? { navGuard: true } : null
      });
      return undefined;

    case 'set-settings':
      settings = Object.assign({}, DEFAULTS, message.settings || {});
      settings.allowlist = cleanDomainList(settings.allowlist);
      settings.customBlocklist = cleanDomainList(settings.customBlocklist);
      settings.schemaVersion = SCHEMA_VERSION;
      saveSettings().then(function () {
        broadcastToggle(settings.enabled !== false);
        sendResponse({ ok: true, settings: settings });
      }).catch(function (e) {
        sendResponse({ ok: false, error: String((e && e.message) || e) });
      });
      return true;

    case 'add-allow': {
      const domain = normalizeDomain(message.domain);
      if (!domain) { sendResponse({ ok: false }); return undefined; }
      if (settings.allowlist.indexOf(domain) === -1) settings.allowlist.push(domain);
      saveSettings().then(function () { sendResponse({ ok: true, domain: domain }); }).catch(function () { sendResponse({ ok: false }); });
      return true;
    }

    case 'remove-allow': {
      const domain = normalizeDomain(message.domain);
      settings.allowlist = settings.allowlist.filter(function (d) { return d !== domain; });
      saveSettings().then(function () { sendResponse({ ok: true }); }).catch(function () { sendResponse({ ok: false }); });
      return true;
    }

    case 'reset-stats':
      stats = Object.assign({}, DEFAULT_STATS);
      chrome.storage.local.set({ stats: stats }).then(function () {
        updateBadge();
        sendResponse({ ok: true, stats: stats });
      }).catch(function () { sendResponse({ ok: false }); });
      return true;

    case 'clear-log':
      blockedLog = [];
      chrome.storage.local.set({ blockedLog: blockedLog }).then(function () { sendResponse({ ok: true }); }).catch(function () {});
      return true;

    case 'open-popup':
      sendResponse({ ok: true });
      return undefined;

    default:
      return undefined;
  }
});
