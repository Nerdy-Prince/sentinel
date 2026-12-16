/**
 * Sentinel — guard-core unit tests   (v4)
 * Run: node tests/guard.test.js
 */
'use strict';

const assert = require('node:assert/strict');
const C = require('../guard-core.js');

const BASE = 'https://comic.example.com/chapter/12';
const strict = {
  enabled: true,
  allowSameOrigin: true,
  allowSameSite: true,
  allowlist: [],
  customBlocklist: []
};

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  \u2713 ' + name);
}

console.log('Sentinel · guard-core tests\n');

test('normalizeHost strips scheme, path, port and www', function () {
  assert.equal(C.normalizeHost('https://WWW.Example.com:8443/path?q=1'), 'example.com');
  assert.equal(C.normalizeHost('.ads.example.org'), 'ads.example.org');
  assert.equal(C.normalizeHost('EXAMPLE.COM'), 'example.com');
});

test('hostMatches supports exact host and subdomains', function () {
  assert.equal(C.hostMatches('comic.example.com', 'example.com'), true);
  assert.equal(C.hostMatches('example.com', 'example.com'), true);
  assert.equal(C.hostMatches('notexample.com', 'example.com'), false);
});

test('registrableDomain handles plain, multi-label and platform suffixes', function () {
  assert.equal(C.registrableDomain('www.example.com'), 'example.com');
  assert.equal(C.registrableDomain('a.b.example.co.uk'), 'example.co.uk');
  assert.equal(C.registrableDomain('alice.github.io'), 'alice.github.io');
  assert.equal(C.registrableDomain('127.0.0.1'), '127.0.0.1');
});

test('sameSite groups sub-domains but not platform tenants', function () {
  assert.equal(C.sameSite('www.example.com', 'api.example.com'), true);
  assert.equal(C.sameSite('example.com', 'example.net'), false);
  assert.equal(C.sameSite('alice.github.io', 'bob.github.io'), false);
});

/* ------------------------- classifyTarget ------------------------- */

test('classifyTarget allows same-origin and same-site navigations', function () {
  assert.equal(C.classifyTarget('/chapter/13', strict, BASE).action, 'allow');
  assert.equal(C.classifyTarget('https://comic.example.com/page', strict, BASE).action, 'allow');
  assert.equal(C.classifyTarget('https://cdn.comic.example.com/x', strict, BASE).action, 'allow');
  assert.equal(C.classifyTarget('#section', strict, BASE).action, 'allow');
});

test('classifyTarget asks for a plain cross-site navigation', function () {
  const d = C.classifyTarget('https://other-site.example.net/page', strict, BASE);
  assert.equal(d.action, 'ask');
  assert.equal(d.host, 'other-site.example.net');
});

test('classifyTarget blocks known ad hosts and redirectors', function () {
  assert.equal(C.classifyTarget('https://track.doubleclick.net/x', strict, BASE).action, 'block');
  assert.equal(C.classifyTarget('https://adf.ly/12345', strict, BASE).action, 'block');
  assert.equal(C.classifyTarget('https://x.propellerads.com/y', strict, BASE).action, 'block');
});

test('classifyTarget does not treat plain shorteners or big portals as ads', function () {
  assert.equal(C.classifyTarget('https://t.co/abc', strict, BASE).action, 'ask');
  assert.equal(C.classifyTarget('https://bit.ly/abc', strict, BASE).action, 'ask');
  assert.equal(C.classifyTarget('https://yandex.ru/search', strict, BASE).action, 'ask');
  assert.equal(C.isKnownShortener('bit.ly'), true);
  assert.equal(C.isKnownAdHost('yandex.ru'), false);
});

test('classifyTarget blocks the custom blocklist even for same-origin', function () {
  const cfg = Object.assign({}, strict, { customBlocklist: ['comic.example.com'] });
  assert.equal(C.classifyTarget('/chapter/13', cfg, BASE).action, 'block');
});

test('classifyTarget allows anything on the allowlist', function () {
  const cfg = Object.assign({}, strict, { allowlist: ['mirror.example.org'] });
  assert.equal(C.classifyTarget('https://cdn.mirror.example.org/read', cfg, BASE).action, 'allow');
});

test('classifyTarget blocks dangerous schemes', function () {
  assert.equal(C.classifyTarget('javascript:alert(1)', strict, BASE).action, 'block');
  assert.equal(C.classifyTarget('data:text/html,x', strict, BASE).action, 'block');
  assert.equal(C.classifyTarget('about:blank', strict, BASE).action, 'block');
  assert.equal(C.classifyTarget('mailto:a@b.com', strict, BASE).action, 'allow');
  assert.equal(C.classifyTarget('tel:+123', strict, BASE).action, 'allow');
});

test('classifyTarget allows everything when the master switch is off', function () {
  assert.equal(C.classifyTarget('https://track.doubleclick.net/x', { enabled: false }, BASE).action, 'allow');
});

/* ------------------------- classifyClick (v4) ------------------------- */

test('classifyClick resolves a multi-hop gateway chain to its final ad host', function () {
  const wrapped = 'https://go.example.com/out?url=' + encodeURIComponent(
    'https://sub.adf.ly/abc?' + 'url=' + encodeURIComponent('https://ads.doubleclick.net/track'));
  const d = C.classifyClick(wrapped, strict, BASE);
  assert.equal(d.action, 'block');
  assert.ok(d.chain.length >= 2, 'chain should record the hops: ' + JSON.stringify(d.chain));
});

test('classifyClick blocks a harmless-looking gateway that ends on an ad host', function () {
  const wrapped = 'https://tracking.example.net/redirect?u=' + encodeURIComponent('https://x.popads.net/pop');
  const d = C.classifyClick(wrapped, strict, BASE);
  assert.equal(d.action, 'block');
  assert.equal(d.reason, 'known-ad');
});

test('classifyClick unwraps a safe wrapper to a real link and allows it', function () {
  const wrapped = 'https://adf.ly/1?' + 'url=' + encodeURIComponent('https://comic.example.com/next');
  const d = C.classifyClick(wrapped, strict, BASE);
  assert.equal(d.action, 'allow');
  assert.equal(d.unwrapped, true);
  assert.equal(d.url, 'https://comic.example.com/next');
});

test('classifyClick asks (never silently blocks) a genuine external link', function () {
  const d = C.classifyClick('https://friend.example.net/article', strict, BASE);
  assert.equal(d.action, 'ask');
});

test('classifyClick never rewrites an OAuth redirect_uri', function () {
  const oauth = 'https://accounts.google.com/o/oauth2/auth?redirect_uri=' + encodeURIComponent('https://app.example.com/callback');
  const d = C.classifyClick(oauth, strict, BASE);
  assert.equal(d.unwrapped, false);
  assert.equal(d.action, 'ask');
});

/* ------------------------- pop-ups ------------------------- */

const GH = 'https://github.com/settings/profile';

test('classifyPopup allows same-origin pop-ups (GitHub profile editor)', function () {
  const d = C.classifyPopup('https://github.com/settings/profile/picture', strict, GH, { userActivated: true });
  assert.equal(d.action, 'allow');
  assert.equal(d.reason, 'same-origin');
});

test('classifyPopup blocks automatic cross-site pop-ups', function () {
  const d = C.classifyPopup('https://evil.example.net/pop', strict, GH, { userActivated: false });
  assert.equal(d.action, 'block');
  assert.equal(d.reason, 'auto-popup');
});

test('classifyPopup blocks ad-network pop-ups even on a real gesture', function () {
  const d = C.classifyPopup('https://x.doubleclick.net/pop', strict, GH, { userActivated: true });
  assert.equal(d.action, 'block');
  assert.equal(d.reason, 'known-ad');
});

test('classifyPopup allows a gesture-driven cross-site window by default', function () {
  const d = C.classifyPopup('https://share.example.net/window', strict, GH, { userActivated: true });
  assert.equal(d.action, 'allow');
  assert.equal(d.reason, 'user-gesture');
});

test('classifyPopup respects strict "allowlisted domains only" mode', function () {
  const cfg = Object.assign({}, strict, { allowWhitelistedPopups: true, allowlist: ['share.example.net'] });
  assert.equal(C.classifyPopup('https://share.example.net/w', cfg, GH, { userActivated: true }).action, 'allow');
  assert.equal(C.classifyPopup('https://other.example.net/w', cfg, GH, { userActivated: true }).action, 'block');
});

test('classifyPopup allows auth providers and blanks on a gesture', function () {
  assert.equal(C.classifyPopup('https://accounts.google.com/o/oauth', strict, GH, { userActivated: false }).action, 'allow');
  assert.equal(C.classifyPopup('about:blank', strict, GH, { userActivated: false }).action, 'block');
  assert.equal(C.classifyPopup('about:blank', strict, GH, { userActivated: true }).action, 'allow');
});

/* ------------------------- navigation guard ------------------------- */

test('classifyNavigation: an explicit approval always wins, even for an ad host', function () {
  const cfg = Object.assign({}, strict, { navGuardMode: 'smart', guardNavigation: true });
  const d = C.classifyNavigation({ fromUrl: 'https://a.com/x', toUrl: 'https://x.doubleclick.net/a', approved: true }, cfg);
  assert.equal(d.action, 'allow');
  assert.equal(d.reason, 'approved');
});

test('classifyNavigation in "ad" mode only blocks ad hosts', function () {
  const cfg = Object.assign({}, strict, { navGuardMode: 'ad', guardNavigation: true });
  assert.equal(C.classifyNavigation({ fromUrl: 'https://a.com/x', toUrl: 'https://b.com/y', transitionType: 'link' }, cfg).action, 'allow');
  assert.equal(C.classifyNavigation({ fromUrl: 'https://a.com/x', toUrl: 'https://x.doubleclick.net/a' }, cfg).action, 'block');
});

test('classifyNavigation in smart mode asks for a silent cross-site hop', function () {
  const cfg = Object.assign({}, strict, { navGuardMode: 'smart', guardNavigation: true });
  const d = C.classifyNavigation({ fromUrl: 'https://a.com/x', toUrl: 'https://b.com/y', transitionType: 'link' }, cfg);
  assert.equal(d.action, 'ask');
  assert.equal(d.reason, 'auto-redirect');
});

test('classifyNavigation smart mode asks when a click lands somewhere else', function () {
  const cfg = Object.assign({}, strict, { navGuardMode: 'smart', guardNavigation: true });
  const d = C.classifyNavigation({
    fromUrl: 'https://a.com/x', toUrl: 'https://advertiser.net/lp',
    transitionType: 'link', gestureAgeMs: 300, gestureHost: 'friend.example.net'
  }, cfg);
  assert.equal(d.action, 'ask');
  assert.equal(d.reason, 'click-diverged');
});

test('classifyNavigation smart mode allows a click that lands where it pointed', function () {
  const cfg = Object.assign({}, strict, { navGuardMode: 'smart', guardNavigation: true });
  const d = C.classifyNavigation({
    fromUrl: 'https://a.com/x', toUrl: 'https://friend.example.net/article',
    transitionType: 'link', gestureAgeMs: 300, gestureHost: 'friend.example.net'
  }, cfg);
  assert.equal(d.action, 'allow');
  assert.equal(d.reason, 'click-matched');
});

test('classifyNavigation smart mode asks for a scripted cross-site hop right after a click', function () {
  const cfg = Object.assign({}, strict, { navGuardMode: 'smart', guardNavigation: true });
  const d = C.classifyNavigation({
    fromUrl: 'https://a.com/x', toUrl: 'https://pop.example.net/lp',
    transitionType: 'link', gestureAgeMs: 200, gestureHost: ''
  }, cfg);
  assert.equal(d.action, 'ask');
});

test('classifyNavigation strict mode blocks a silent cross-site hop', function () {
  const cfg = Object.assign({}, strict, { navGuardMode: 'all', guardNavigation: true });
  const d = C.classifyNavigation({ fromUrl: 'https://a.com/x', toUrl: 'https://b.com/y', transitionType: 'link' }, cfg);
  assert.equal(d.action, 'block');
  assert.equal(d.reason, 'strict-redirect');
});

test('classifyNavigation strict mode spares trusted navigation', function () {
  const cfg = Object.assign({}, strict, { navGuardMode: 'all', guardNavigation: true });
  assert.equal(C.classifyNavigation({ fromUrl: 'https://a.com/x', toUrl: 'https://b.com/y', transitionType: 'typed' }, cfg).action, 'allow');
  assert.equal(C.classifyNavigation({ fromUrl: 'https://a.com/x', toUrl: 'https://b.com/y', transitionQualifiers: ['forward_back'] }, cfg).action, 'allow');
  assert.equal(C.classifyNavigation({ fromUrl: 'https://a.example.com/x', toUrl: 'https://b.example.com/y' }, cfg).action, 'allow');
  assert.equal(C.classifyNavigation({ fromUrl: 'https://a.com/x', toUrl: 'https://b.com/y', approved: true }, cfg).action, 'allow');
  assert.equal(C.classifyNavigation({ fromUrl: '', toUrl: 'https://b.com/y' }, cfg).action, 'allow');
});

/* ------------------------- redirect unwrapping ------------------------- */

test('decodeRedirect unwraps nested redirect parameters', function () {
  const url = 'https://gate.example.com/go?url=' + encodeURIComponent('https://ads.example.net/pop');
  assert.equal(C.decodeRedirect(url, BASE), 'https://ads.example.net/pop');
  const deep = 'https://adf.ly/abc?u=' + encodeURIComponent('https://b.example/go?r=' + encodeURIComponent('https://comic.example.com/final'));
  assert.equal(C.decodeRedirect(deep, BASE), 'https://comic.example.com/final');
});

test('decodeRedirect does not mangle normal links', function () {
  assert.equal(C.decodeRedirect('https://comic.example.com/ch?page=2', BASE), null);
  assert.equal(C.decodeRedirect('https://shop.example.com/search?q=shoes', BASE), null);
  assert.equal(C.decodeRedirect('https://comic.example.com/normal', BASE), null);
});

test('decodeRedirect never rewrites an OAuth redirect_uri', function () {
  const oauth = 'https://accounts.google.com/o/oauth2/auth?redirect_uri=' + encodeURIComponent('https://app.example.com/callback');
  assert.equal(C.decodeRedirect(oauth, BASE), null);
  const github = 'https://github.com/login/oauth/authorize?redirect_uri=' + encodeURIComponent('https://app.example.com/cb');
  assert.equal(C.decodeRedirect(github, BASE), null);
});

test('decodeRedirect unwraps a known redirect path on an unknown host', function () {
  const url = 'https://some-landing.test/out?redirect_uri=' + encodeURIComponent('https://target.example.org/x');
  assert.equal(C.decodeRedirect(url, BASE), 'https://target.example.org/x');
});

test('effectiveDestination reports the full host chain', function () {
  const wrapped = 'https://adf.ly/1?url=' + encodeURIComponent('https://landing.example.net/out?url=' + encodeURIComponent('https://final.example.org/x'));
  const dest = C.effectiveDestination(wrapped, BASE);
  assert.equal(dest.unwrapped, true);
  assert.equal(dest.finalHost, 'final.example.org');
  assert.ok(dest.hosts.length >= 2);
});

test('sanitizeHref rewrites safe wrappers and rejects unsafe ones', function () {
  const safe = 'https://adf.ly/?url=' + encodeURIComponent('https://comic.example.com/next');
  assert.equal(C.sanitizeHref(safe, strict, BASE), 'https://comic.example.com/next');
  const unsafe = 'https://adf.ly/?url=' + encodeURIComponent('https://ads.example.net/pop');
  assert.equal(C.sanitizeHref(unsafe, strict, BASE), null);
});

test('needsPrompt is true only for the ask action', function () {
  assert.equal(C.needsPrompt('https://other.example.net/x', strict, BASE), true);
  assert.equal(C.needsPrompt('/same', strict, BASE), false);
  assert.equal(C.needsPrompt('https://x.doubleclick.net/y', strict, BASE), false);
});

/* ------------------------- bot / human checks (v4.1) ------------------------- */

test('isBotCheckUrl recognises Cloudflare, Turnstile and CAPTCHA providers', function () {
  assert.equal(C.isBotCheckUrl('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1?ray=abc'), true);
  assert.equal(C.isBotCheckUrl('https://example.com/cdn-cgi/challenge-platform/x'), true);
  assert.equal(C.isBotCheckUrl('https://www.google.com/recaptcha/api2/anchor?k=x'), true);
  assert.equal(C.isBotCheckUrl('https://newassets.hcaptcha.com/captcha/v1/x'), true);
  assert.equal(C.isBotCheckUrl('https://geo.captcha-delivery.com/captcha/x'), true);
  assert.equal(C.isBotCheckUrl('https://example.com/article?__cf_chl_rt_tk=abc'), true);
});

test('isBotCheckUrl does not flag ordinary sites', function () {
  assert.equal(C.isBotCheckUrl('https://example.com/challenge-of-the-week'), false);
  assert.equal(C.isBotCheckUrl('https://news.example.net/robot-news'), false);
  assert.equal(C.isBotCheckUrl('https://github.com/login/oauth/authorize?redirect_uri=x'), false);
});

test('classifyTarget lets a challenge page through instead of asking', function () {
  const d = C.classifyTarget('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b', strict, BASE);
  assert.equal(d.action, 'allow');
  assert.equal(d.reason, 'bot-check');
});

test('classifyNavigation lets the challenge EXIT hop through (the Cloudflare bug)', function () {
  const cfg = Object.assign({}, strict, { navGuardMode: 'smart', guardNavigation: true });
  // challenge solved -> redirect to the real site: cross-site, no gesture.
  const d = C.classifyNavigation({
    fromUrl: 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b',
    toUrl: 'https://real-site.example.org/landing',
    transitionType: 'link', gestureAgeMs: -1, gestureHost: ''
  }, cfg);
  assert.equal(d.action, 'allow');
  assert.equal(d.reason, 'bot-check');
  // entering the challenge from the site is fine too
  const enter = C.classifyNavigation({
    fromUrl: 'https://real-site.example.org/page',
    toUrl: 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b',
    transitionType: 'link'
  }, cfg);
  assert.equal(enter.action, 'allow');
});

test('classifyNavigation still asks for a genuine no-gesture cross-site hop', function () {
  const cfg = Object.assign({}, strict, { navGuardMode: 'smart', guardNavigation: true });
  const d = C.classifyNavigation({
    fromUrl: 'https://a.com/x', toUrl: 'https://b.com/y', transitionType: 'link'
  }, cfg);
  assert.equal(d.action, 'ask');
  assert.equal(d.reason, 'auto-redirect');
});

test('classifyPopup allows a CAPTCHA window on a gesture', function () {
  const d = C.classifyPopup('https://newassets.hcaptcha.com/captcha/v1/x', strict, GH, { userActivated: true });
  assert.equal(d.action, 'allow');
  assert.equal(d.reason, 'bot-check');
});

console.log('\n' + passed + '/' + passed + ' tests passed · Nerdy Prince \uD83D\uDC51');
