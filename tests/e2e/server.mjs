// Local test server for Comic Guard E2E tests.
import http from 'node:http';
import { URL } from 'node:url';

const PORT = Number(process.env.PORT || 8799);
const HOST = '127.0.0.1';
// Stand-in for challenges.cloudflare.com. The real host is HSTS-preloaded, so a
// local http:// mapping to it gets upgraded to https and fails; this host is not
// preloaded and the guard detects the challenge by its /cdn-cgi/ path anyway.
const CHALLENGE_HOST = process.env.CHALLENGE_HOST || 'cf-gate.example.net';

const FINAL_PAGE = (marker) => `<!doctype html>
<html><head><meta charset="utf-8"><title>FINAL::${marker}</title></head>
<body><h1 id="marker">FINAL</h1><p>marker=${marker}</p>
<script>window.__finalReached = new Date().toISOString();</script>
</body></html>`;

const START_PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>START</title>
<script>
  window.__vectorEvents = [];
  function logEvent(name, detail) { window.__vectorEvents.push({ name: name, detail: detail || '', t: Date.now() }); }
  window.__logEvent = logEvent;
  window.__adNetworkCalls = [];
  function runVector(vector, target) {
    try {
      switch (vector) {
        case 'assign': logEvent('assign', target); location.assign(target); break;
        case 'replace': logEvent('replace', target); location.replace(target); break;
        case 'href': logEvent('href', target); location.href = target; break;
        case 'whref': logEvent('whref', target); window.location.href = target; break;
        case 'winloc': logEvent('winloc', target); window.location = target; break;
        case 'docloc': logEvent('docloc', target); document.location = target; break;
        case 'dochref': logEvent('dochref', target); document.location.href = target; break;
        case 'delayed': logEvent('delayed', target); setTimeout(function(){ location.href = target; }, 500); break;
        case 'open': logEvent('open', target); window.__popupHandle = window.open(target, '_blank'); break;
        case 'opennamed': logEvent('opennamed', target); window.__popupHandle = window.open(target, 'adwindow'); break;
        case 'openblank': logEvent('openblank', target); window.__popupHandle = window.open('', '_blank'); break;
        case 'anchor': { var a=document.createElement('a'); a.href=target; a.id='autolink'; a.textContent='go'; document.body.appendChild(a); logEvent('anchor', target); a.click(); break; }
        case 'form': { var f=document.createElement('form'); f.method='get'; f.action=target; f.id='testform'; var i=document.createElement('input'); i.name='x'; i.value='1'; f.appendChild(i); document.body.appendChild(f); logEvent('form', target); f.submit(); break; }
        case 'metarefresh': { var m=document.createElement('meta'); m.httpEquiv='refresh'; m.content='0;url='+target; document.head.appendChild(m); logEvent('metarefresh', target); break; }
      }
    } catch (e) { logEvent('error', String(e && e.message || e)); }
  }
  window.__runVector = runVector;
</script>
</head>
<body>
  <h1 id="title">START</h1>
  <p id="origin"></p>
  <p>
    <a id="extlink" href="#">external link</a>
    <a id="samlink" href="/final.html?marker=same">same-origin link</a>
    <a id="wrapperlink" href="#">wrapper link</a>
    <a id="chainlink" href="#">chained gateway link</a>
    <a id="blanklink" target="_blank" href="#">blank external</a>
  </p>
  <p>
    <button id="popbtn" type="button">open ad popup</button>
    <button id="samepopbtn" type="button">open same-site popup</button>
    <button id="gesturepopbtn" type="button">open cross-site popup</button>
    <button id="navbtn" type="button">location.href</button>
    <button id="assignbtn" type="button">location.assign</button>
    <button id="formbtn" type="button">submit form</button>
    <span id="divnav" role="link" style="cursor:pointer;text-decoration:underline;color:#c00">div click-hijack</span>
    <span id="hijackbtn" role="button" style="cursor:pointer;text-decoration:underline;color:#c00">button hijack</span>
  </p>
  <script>
    var EXTERNAL = 'http://localhost:${PORT}/final.html?marker=click';
    var POPUP = 'http://doubleclick.net:${PORT}/ad.html?marker=popup';
    var SAMEPOPUP = 'http://127.0.0.1:${PORT}/final.html?marker=popup-same';
    var GESTUREPOPUP = 'http://localhost:${PORT}/final.html?marker=popup-gesture';
    document.getElementById('origin').textContent = location.origin;
    window.__origin = location.origin;
    document.getElementById('extlink').setAttribute('href', EXTERNAL);
    document.getElementById('wrapperlink').setAttribute('href', 'https://adf.ly/1?url=' + encodeURIComponent('http://localhost:${PORT}/final.html?marker=wrapped'));
    document.getElementById('chainlink').setAttribute('href', 'https://adf.ly/1?url=' + encodeURIComponent('https://landing.example.net/out?url=' + encodeURIComponent('https://x.doubleclick.net/ad')));
    document.getElementById('blanklink').setAttribute('href', 'http://localhost:${PORT}/final.html?marker=blank');
    document.getElementById('popbtn').addEventListener('click', function(){ window.__popupHandle = window.open(POPUP, '_blank'); });
    document.getElementById('samepopbtn').addEventListener('click', function(){ window.__popupHandle = window.open(SAMEPOPUP, '_blank'); });
    document.getElementById('gesturepopbtn').addEventListener('click', function(){ window.__popupHandle = window.open(GESTUREPOPUP, '_blank'); });
    document.getElementById('navbtn').addEventListener('click', function(){ location.href = EXTERNAL; });
    document.getElementById('assignbtn').addEventListener('click', function(){ location.assign(EXTERNAL); });
    document.getElementById('formbtn').addEventListener('click', function(){ var f=document.createElement('form'); f.method='get'; f.action=EXTERNAL; document.body.appendChild(f); f.submit(); });
    document.getElementById('divnav').addEventListener('click', function(){ location.href = EXTERNAL; });
    document.getElementById('hijackbtn').addEventListener('click', function(){ window.open('http://doubleclick.net:${PORT}/ad.html?marker=hijack', '_blank'); });

    var params = new URLSearchParams(location.search);
    var vector = params.get('vector');
    var target = params.get('target') || EXTERNAL;
    window.__TARGET = target;
    window.__VECTOR = vector;
    if (params.get('overlay')) {
      var ov = document.createElement('div');
      ov.id = 'overlay';
      ov.className = 'np-test-overlay';
      ov.setAttribute('style', 'position:fixed;left:0;top:0;width:100vw;height:100vh;z-index:9999;background:rgba(255,0,0,0.03)');
      ov.textContent = 'overlay';
      document.body.appendChild(ov);
    }
    if (vector && !sessionStorage.getItem('np-ran')) {
      sessionStorage.setItem('np-ran', '1');
      var delay = Number(params.get('delay') || 50);
      setTimeout(function(){ window.__runVector(vector, target); }, delay);
    }
  </script>
</body></html>`;

const server = http.createServer((req, res) => {
  const u = new URL(req.url, `http://${req.headers.host}`);
  const marker = u.searchParams.get('marker') || 'x';
  const send = (body, type = 'text/html; charset=utf-8') => {
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
    res.end(body);
  };

  if (u.pathname === '/final.html') return send(FINAL_PAGE(marker));
  if (u.pathname === '/' || u.pathname === '/start' || u.pathname === '/harness.html') return send(START_PAGE);

  // --- Cloudflare "verify you are human" simulation -----------------------
  // A site page that (as many real sites do) hands the tab off to Cloudflare's
  // challenge platform on another origin, and the challenge then redirects to
  // the real destination once the check is done. The guard must never silently
  // swallow any hop of this flow.
  if (u.pathname === '/cf') {
    return send(`<!doctype html><html><head><meta charset="utf-8"><title>CF SITE</title>
<script>
  setTimeout(function () {
    location.href = 'http://${CHALLENGE_HOST}:${PORT}/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1?ray=abc&__cf_chl_rt_tk=tok' + Date.now();
  }, 120);
</script></head><body><h1>SITE</h1><p>behind cloudflare</p></body></html>`);
  }
  if (u.pathname.startsWith('/cdn-cgi/challenge-platform/')) {
    return send(`<!doctype html><html><head><meta charset="utf-8"><title>Just a moment...</title>
<script>
  window.__cfChallengeRendered = true;
  setTimeout(function () {
    // Simulate the challenge finishing and sending the tab back to the real site
    // (a cross-site, no-gesture hop — the exact shape that used to be swallowed).
    location.href = 'http://127.0.0.1:${PORT}/final.html?marker=cf';
  }, 900);
</script></head><body><h1 id="cfq">Verify you are human</h1>
<div class="cf-turnstile">are you a robot?</div></body></html>`);
  }
  if (u.pathname === '/cf-done') return send(FINAL_PAGE('cf'));
  if (u.pathname === '/cf-samesite') {
    // Same-site challenge path, as Cloudflare uses on a site's own domain.
    return send(`<!doctype html><html><head><meta charset="utf-8"><title>Just a moment...</title>
<script>
  setTimeout(function () { location.href = '/final.html?marker=cf-same'; }, 700);
</script></head><body><h1>Verify you are human</h1><div>/cdn-cgi/challenge-platform/</div></body></html>`);
  }
  if (u.pathname === '/ad.html') return send(`<!doctype html><html><head><title>AD</title></head><body><h1>AD</h1><p>simulated ad</p></body></html>`);
  if (u.pathname === '/beacon') return send('ok', 'text/plain');
  if (u.pathname === '/redirect302') {
    res.writeHead(302, { location: `http://localhost:${PORT}/final.html?marker=server302`, 'cache-control': 'no-store' });
    return res.end();
  }
  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('not found');
});

server.listen(PORT, HOST, () => console.log(`test server on http://${HOST}:${PORT}`));
