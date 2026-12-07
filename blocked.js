/**
 * Sentinel — blocked.js   (v4)
 * Controller for the navigation-guard interstitial page.
 */
'use strict';

(function () {
  const params = new URLSearchParams(location.search);
  const to = params.get('to') || '';
  const from = params.get('from') || '';
  const reason = params.get('reason') || 'external';

  const $ = function (id) { return document.getElementById(id); };

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return url; }
  }

  $('toBox').textContent = to || '(نامشخص)';
  $('fromBox').textContent = from || '(نامشخص)';
  $('hostText').textContent = to ? hostOf(to) : '';
  $('kindText').textContent = reason === 'ad' ? 'تبلیغاتی' : 'بیرونی';

  const pill = $('reasonPill');
  if (reason === 'ad') { pill.hidden = false; pill.textContent = '⚠️ مقصد در فهرست تبلیغات/ردیاب‌هاست'; }

  function send(message) {
    return new Promise(function (resolve) {
      try { chrome.runtime.sendMessage(message, function (r) { resolve(r); }); }
      catch (e) { resolve(null); }
    });
  }

  function go(url) {
    try { location.replace(url); } catch (e) { location.href = url; }
  }

  $('openBtn').addEventListener('click', async function () {
    if (!to) return;
    await send({ type: 'approve-nav', url: to, chain: [hostOf(to)] });
    go(to);
  });

  $('alwaysBtn').addEventListener('click', async function () {
    if (!to) return;
    await send({ type: 'add-allow', domain: hostOf(to) });
    await send({ type: 'approve-nav', url: to, chain: [hostOf(to)] });
    go(to);
  });

  $('backBtn').addEventListener('click', function () {
    if (from) send({ type: 'navigate-tab', url: from });
    else if (history.length > 1) history.back();
    else send({ type: 'navigate-tab', url: 'about:blank' });
  });

  // Keyboard shortcuts: Enter = open, Escape = back.
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') $('openBtn').click();
    else if (e.key === 'Escape') $('backBtn').click();
  });
})();
