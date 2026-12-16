/**
 * Sentinel — popup.js   (v4)
 */
'use strict';

const TOGGLE_IDS = [
  'enabled', 'askBeforeRedirect', 'guardExternalClicks', 'blockPopups',
  'guardMetaRefresh', 'guardForms', 'guardOverlays', 'unwrapRedirectParams',
  'cosmetics', 'allowWhitelistedPopups', 'guardBotChecks'
];

const KIND_LABELS = {
  'ad-redirect': 'تبلیغ',
  'redirect': 'ریدایرکت',
  'hijack': 'کلیک‌ربایی',
  'popup': 'پاپ‌آپ',
  'link': 'لینک',
  'meta-refresh': 'متا',
  'meta': 'متا',
  'form': 'فرم',
  'overlay': 'اورلی',
  'external': 'خارجی',
  'ad': 'تبلیغ'
};

const $ = function (id) { return document.getElementById(id); };
let state = { settings: {}, stats: {}, blockedLog: [] };

function normalizeDomain(input) {
  return String(input || '').trim().toLowerCase()
    .replace(/^https?:\/\//, '')
    .split(/[\/?#@:]/)[0]
    .replace(/^\.+/, '')
    .replace(/^www\./, '');
}

function parseList(text) {
  const out = [];
  String(text || '').split(/[\n,]/).forEach(function (line) {
    const d = normalizeDomain(line);
    if (d && out.indexOf(d) === -1) out.push(d);
  });
  return out;
}

function collectSettings() {
  const settings = {};
  TOGGLE_IDS.forEach(function (id) { const el = $(id); if (el) settings[id] = el.checked; });
  settings.navGuardMode = state.settings.navGuardMode || 'smart';
  settings.allowlist = parseList($('allowlist').value);
  settings.customBlocklist = parseList($('blocklist').value);
  return settings;
}

function renderModes() {
  const current = state.settings.navGuardMode || 'smart';
  const buttons = document.querySelectorAll('#modeGrid .mode');
  for (let i = 0; i < buttons.length; i++) {
    buttons[i].classList.toggle('active', buttons[i].getAttribute('data-mode') === current);
  }
}

function render() {
  const s = state.settings || {};
  TOGGLE_IDS.forEach(function (id) { const el = $(id); if (el) el.checked = Boolean(s[id]); });
  $('allowlist').value = Array.isArray(s.allowlist) ? s.allowlist.join('\n') : '';
  $('blocklist').value = Array.isArray(s.customBlocklist) ? s.customBlocklist.join('\n') : '';

  const on = s.enabled !== false;
  const pill = $('statusPill');
  pill.classList.toggle('off', !on);
  pill.querySelector('b').textContent = on ? 'فعال' : 'متوقف';

  renderModes();
  renderAllowChips(s.allowlist || []);
  renderStats(state.stats || {});
  renderLog(state.blockedLog || []);
}

function renderAllowChips(list) {
  const box = $('allowChips');
  box.textContent = '';
  (list || []).forEach(function (domain) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    const label = document.createElement('span');
    label.textContent = domain;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '×';
    btn.title = 'حذف از مجاز';
    btn.addEventListener('click', function () {
      chrome.runtime.sendMessage({ type: 'remove-allow', domain: domain }, function () { load(); });
    });
    chip.appendChild(label);
    chip.appendChild(btn);
    box.appendChild(chip);
  });
}

function renderStats(stats) {
  const pairs = [
    ['statRedirects', 'redirects'], ['statHijacks', 'hijacks'], ['statPopups', 'popups'],
    ['statLinks', 'links'], ['statMeta', 'meta'], ['statForms', 'forms'],
    ['statOverlays', 'overlays'], ['statAds', 'ads']
  ];
  pairs.forEach(function (p) {
    const el = $(p[0]);
    if (el) el.textContent = String(Number((stats || {})[p[1]]) || 0);
  });
}

function timeAgo(ts) {
  const diff = Math.max(0, Date.now() - Number(ts || 0)) / 1000;
  if (diff < 60) return 'همین حالا';
  if (diff < 3600) return Math.floor(diff / 60) + ' دقیقه پیش';
  if (diff < 86400) return Math.floor(diff / 3600) + ' ساعت پیش';
  return Math.floor(diff / 86400) + ' روز پیش';
}

function renderLog(list) {
  const box = $('blockedLog');
  box.textContent = '';
  if (!list.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'هنوز چیزی مسدود نشده است.';
    box.appendChild(empty);
    return;
  }
  list.slice(0, 30).forEach(function (item) {
    const row = document.createElement('div');
    row.className = 'log-item';

    const kind = document.createElement('span');
    kind.className = 'kind' + (String(item.kind).indexOf('ad') === 0 ? ' ad' : '');
    kind.textContent = KIND_LABELS[item.kind] || item.kind || '—';

    const u = document.createElement('span');
    u.className = 'u';
    u.textContent = item.url || item.host || '(نامشخص)';
    u.title = (item.url || '') + '  ·  ' + timeAgo(item.time);

    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'mini';
    open.textContent = 'باز کن';
    open.disabled = !item.url;
    open.addEventListener('click', function () {
      if (!item.url) return;
      chrome.runtime.sendMessage({ type: 'open-url', url: item.url, newTab: true });
    });

    row.appendChild(kind);
    row.appendChild(u);
    row.appendChild(open);
    box.appendChild(row);
  });
}

function save() {
  chrome.runtime.sendMessage({ type: 'set-settings', settings: collectSettings() }, function (response) {
    if (response && response.error) showTestResult('خطا در ذخیره: ' + response.error, 'fail');
    else if (response && response.settings) { state.settings = response.settings; render(); }
  });
}

function showTestResult(text, kind) {
  const el = $('testResult');
  el.textContent = text;
  el.className = 'test-result' + (kind ? ' ' + kind : '');
}

function load() {
  chrome.runtime.sendMessage({ type: 'get-state' }, function (response) {
    if (!response) return;
    state = { settings: response.settings || {}, stats: response.stats || {}, blockedLog: response.blockedLog || [] };
    render();
  });
}

/* ---------- events ---------- */
TOGGLE_IDS.forEach(function (id) {
  const el = $(id);
  if (el) el.addEventListener('change', save);
});

document.querySelectorAll('#modeGrid .mode').forEach(function (btn) {
  btn.addEventListener('click', function () {
    state.settings.navGuardMode = btn.getAttribute('data-mode');
    renderModes();
    save();
  });
});

['allowlist', 'blocklist'].forEach(function (id) {
  $(id).addEventListener('change', save);
  $(id).addEventListener('blur', save);
});

$('statusPill').addEventListener('click', function () {
  const enabled = $('enabled');
  enabled.checked = !enabled.checked;
  save();
});

$('resetBtn').addEventListener('click', function () {
  chrome.runtime.sendMessage({ type: 'reset-stats' }, function (response) {
    if (response && response.stats) { state.stats = response.stats; renderStats(state.stats); }
    showTestResult('آمار پاک شد.', 'ok');
  });
});

$('clearLogBtn').addEventListener('click', function () {
  chrome.runtime.sendMessage({ type: 'clear-log' }, function () { load(); });
});

$('testBtn').addEventListener('click', function () {
  showTestResult('در حال تست…');
  chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
    const tab = tabs && tabs[0];
    if (!tab || !tab.id || /^(chrome|edge|about|chrome-extension):/.test(tab.url || '')) {
      showTestResult('اینجا صفحهٔ قابل تستی نیست. یک سایت باز کن.', 'fail');
      return;
    }
    chrome.tabs.sendMessage(tab.id, { type: 'self-test' }, function (response) {
      if (chrome.runtime.lastError || !response) {
        showTestResult('کانتنت‌اسکریپت در این صفحه فعال نیست. صفحه را ریلود کن.', 'fail');
        return;
      }
      setTimeout(function () {
        chrome.runtime.sendMessage({ type: 'get-state' }, function (s) {
          if (s) { state = { settings: s.settings, stats: s.stats, blockedLog: s.blockedLog || [] }; render(); }
          showTestResult('✅ سپر فعال است و به تلاش‌های تست پاسخ داد.', 'ok');
        });
      }, 350);
    });
  });
});

$('exportBtn').addEventListener('click', function () {
  chrome.runtime.sendMessage({ type: 'get-state' }, function (response) {
    if (!response) return;
    const payload = { app: 'Sentinel', version: 4, settings: response.settings };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sentinel-settings.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  });
});

$('importBtn').addEventListener('click', function () { $('importFile').click(); });

$('importFile').addEventListener('change', function (event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function () {
    try {
      const data = JSON.parse(String(reader.result));
      const settings = data.settings || data;
      chrome.runtime.sendMessage({ type: 'set-settings', settings: settings }, function (response) {
        if (response && response.ok) { showTestResult('تنظیمات وارد شد.', 'ok'); load(); }
        else showTestResult('واردکردن ناموفق بود.', 'fail');
      });
    } catch (e) {
      showTestResult('فایل JSON معتبر نیست.', 'fail');
    }
  };
  reader.readAsText(file);
  event.target.value = '';
});

load();
setInterval(load, 1500);
