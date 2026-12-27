// Real-browser check of show_artifact: a host page standing in for cc frames the widget page through a proxy that mounts a
// sandboxed backend at plugins/code-artifact/, serves cc's real /pluginBridge.js, hands the page a real call's arguments and keeps the replies it sends.
// A second port plays the CDN, so nothing leaves loopback. A third stands in for cc's REST, for calls with a `dir`.
// Run: CC_CHECKOUT=<code-conductor checkout> node harness/playwright/show.mjs   (export CC_PROJECTS_ROOT outside cc)
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeFile, BROWSER } from './resolve.mjs';
import { runExec } from '../../tests/_fakeExec.mjs';

const { bootServer, withPage } = await import(BROWSER);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const outDir = path.join(HERE, 'out');
mkdirSync(outDir, { recursive: true });
const MOUNT = '/plugins/code-artifact';
const BRIDGE = readFileSync(bridgeFile());

const listen = async (server) => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${server.address().port}`;
};

// A stand-in for cc's REST: `demo` is a local project, `far` is on another System, whose commands run here all the same.
const PLACEMENTS = { demo: { system: 'local', remoteId: null }, far: { system: 'docker', remoteId: 'box' } };
const conductor = http.createServer(async (req, res) => {
  const answer = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const name = /^\/api\/projects\/([^/]+)\/location$/.exec(req.url)?.[1];
  if (name) return PLACEMENTS[name] ? answer(200, { name, ...PLACEMENTS[name] }) : answer(404, {});
  if (req.url !== '/api/exec') return answer(404, {});
  let text = '';
  req.setEncoding('utf8');
  for await (const chunk of req) text += chunk;
  const { status, body } = await runExec(JSON.parse(text));
  return answer(status, body);
});
const conductorUrl = await listen(conductor);

// The same sandbox as seed.mjs: an empty PROJECTS_ROOT keeps the boot migration off the real store.
const boot = () => bootServer({
  cwd: ROOT, entry: 'server.js',
  sandbox: { dirs: { CONDUCTOR_PLUGIN_DATA_DIR: 'store' }, env: { CONDUCTOR_URL: conductorUrl, PROJECTS_ROOT: '' } },
});

const CDN_FILES = {
  '/lib.js': ['text/javascript', 'window.libLoaded = true;'],
  '/defer.js': ['text/javascript', "window.log.push('defer');"],
  '/module.js': ['text/javascript', "window.log.push('module');"],
  '/style.css': ['text/css', '#styled { border-top: 7px solid rgb(200, 0, 0); }'],
  '/late.svg': ['image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="gray"/></svg>'],
};
const cdn = http.createServer((req, res) => {
  if (req.url === '/hang.js') return; // never answers
  const file = CDN_FILES[req.url];
  res.writeHead(file ? 200 : 404, { 'content-type': file?.[0] ?? 'text/plain', 'access-control-allow-origin': '*' });
  res.end(file?.[1] ?? '');
});

// The chat: it keeps the call (`widget`, `args`, `replies`) and posts it to the page on `ready`, as cc does live and after a
// reload, and again after each reply. A widget with no height gets `followHeight` and takes each height the page reports.
const hostPage = ({ widget, args, replies }) => `<!doctype html>
<html class="">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>host</title>
<style>:root { color-scheme: light; } :root.dark { color-scheme: dark; } body { margin: 0; padding: 8px; font-family: sans-serif; } p { margin: 0 0 4px; font-size: 13px; }
iframe { display: block; width: 100%; border: 1px solid gray; }</style>
</head>
<body>
<p id="caption"></p>
<iframe id="widget"></iframe>
<script>
if (sessionStorage.dark) document.documentElement.className = 'dark';
const call = ${JSON.stringify({ widget, args, replies }).replace(/</g, '\\u003c')};
const frame = document.getElementById('widget');
caption.textContent = call.widget.title;
if (call.widget.height) frame.style.height = call.widget.height + 'px';
window.postCall = () => frame.contentWindow.postMessage({ cc: 1, type: 'toolCall', toolUseId: 't1', tool: 'show_artifact', arguments: call.args, result: '', replies: call.replies }, location.origin);
window.addEventListener('message', async (e) => {
  if (e.source !== frame.contentWindow) return;
  if (e.data.type === 'ready') {
    postCall();
    if (!call.widget.height) frame.contentWindow.postMessage({ cc: 1, type: 'followHeight' }, location.origin);
  }
  if (e.data.type === 'height') frame.style.height = e.data.height + 'px';
  if (e.data.type !== 'sendReply') return;
  const answer = await (await fetch('/reply', { method: 'POST', body: e.data.text })).json();
  frame.contentWindow.postMessage({ cc: 1, type: 'result', id: e.data.id, ...answer }, location.origin);
  if (answer.ok) { call.replies.push(e.data.text); postCall(); }
});
frame.src = '${MOUNT}' + call.widget.path;
</script>
</body>
</html>`;

let backend = await boot();
let current = null;
let stripFetchSite = false; // plain HTTP to another machine: the browser sends no Sec-Fetch-Site
const host = http.createServer((req, res) => {
  if (req.url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(hostPage(current)); }
  if (req.url === '/reply') {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { text += chunk; });
    req.on('end', () => {
      current.sends += 1;
      if (!current.refuse) current.replies.push(text);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(current.refuse ? { ok: false, code: current.refuse } : { ok: true }));
    });
    return;
  }
  if (req.url === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (req.url === '/pluginBridge.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(BRIDGE); }
  if (!req.url.startsWith(`${MOUNT}/`)) { res.writeHead(404); return res.end(); }
  const headers = { ...req.headers };
  if (stripFetchSite) delete headers['sec-fetch-site'];
  const upstream = http.request(backend.url + req.url.slice(MOUNT.length), { method: req.method, headers }, (up) => {
    res.writeHead(up.statusCode, up.headers);
    up.pipe(res);
  });
  upstream.on('error', () => { res.writeHead(502); res.end(); });
  req.pipe(upstream);
});

const cdnUrl = await listen(cdn);
const hostUrl = await listen(host);

/** Calls show_artifact through the mount and makes the host page show the result. */
async function show(args, project = 'demo') {
  const res = await fetch(`${hostUrl}${MOUNT}/api/mcp`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tool: 'show_artifact', arguments: args, caller: { sessionId: 's', project }, format: 'text', widgetVersion: 1 }),
  });
  const body = await res.json();
  assert.ok(body.widget, JSON.stringify(body));
  current = { widget: body.widget, args, replies: [], sends: 0, refuse: null };
}

const COMPLETE = `<!DOCTYPE html>
<html class="own" lang="nl">
<head>
<script>window.log = ['head']; document.addEventListener('DOMContentLoaded', () => log.push('DOMContentLoaded')); addEventListener('load', () => log.push('load'));</script>
<script src="${cdnUrl}/lib.js"></script>
<script>log.push(window.libLoaded ? 'after-library' : 'library-missing');</script>
<script defer src="${cdnUrl}/defer.js"></script>
<script type="module" src="${cdnUrl}/module.js"></script>
<link rel="stylesheet" href="${cdnUrl}/style.css">
</head>
<body>
<h2 id="styled">Request path</h2>
<p>A complete document with <a id="go" href="#far">an in-page link</a>, an <a href="https://example.com" target="_blank">external one</a> and a <button>button</button>.</p>
<svg viewBox="0 0 320 60" width="100%" height="60" fill="none" stroke="currentColor"><rect x="1" y="10" width="90" height="40" rx="6"/><path d="M91 30h130"/><rect x="221" y="10" width="90" height="40" rx="6"/></svg>
<div style="height: 900px"></div>
<p id="far">Far down.</p>
<script>log.push('body-end');</script>
</body>
</html>`;

const FRAGMENT = `<h3 id="h">A fragment with no styles of its own</h3>
<p>Long running text that has to wrap on a narrow phone instead of pushing the page sideways, followed by a list.</p>
<ul><li>First</li><li>Second</li></ul>
<script>window.ran = true;</script>`;

// The documented reply example, plus a field whose state must survive and a record of what `onReplies` gave synchronously.
const EXAMPLE = readFileSync(path.join(ROOT, 'docs', 'features.md'), 'utf8').match(/```html\n((?:(?!```)[\s\S])*ccChat(?:(?!```)[\s\S])*)```/)[1];
const ASK = `${EXAMPLE}<input id="note" aria-label="Note">
<script>
let seen = 'not called';
ccChat.onReplies((replies) => { if (seen === 'not called') seen = [...replies]; });
window.atLoad = seen;
</script>`;

// Content that changes its height on demand: a late block, a late image, a <details> and an answered state.
const GROWING = `<p>${'Long running text that wraps onto more lines as the page gets narrower. '.repeat(6)}</p>
<details><summary>More</summary><p>Hidden detail.</p><p>Another line.</p></details>
<div id="late"></div>
<div id="answer"></div>
<script>
const late = document.getElementById('late');
window.addBlock = () => late.append(Object.assign(document.createElement('p'), { textContent: 'Added late' }));
window.addImage = () => late.append(Object.assign(new Image(), { src: '${cdnUrl}/late.svg' }));
ccChat.onReplies((replies) => { document.getElementById('answer').innerHTML = replies.map((r) => '<p>Answered: ' + r + '</p>').join(''); });
</script>`;

const folders = mkdtempSync(path.join(os.tmpdir(), 'ca-show-dir-'));
const svg = (width, height, fill) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${fill}"/></svg>`;
/** A fresh folder of everything a page loads by relative URL. */
function folder(name) {
  const dir = path.join(folders, name);
  mkdirSync(path.join(dir, 'sub dir'), { recursive: true });
  const files = {
    'before.svg': svg(160, 100, 'steelblue'),
    'sub dir/after #1.svg': svg(120, 90, 'darkorange'),
    'style.css': '#styled { border-top: 7px solid rgb(200, 0, 0); height: 40px; background: url("sub dir/after%20%231.svg") no-repeat; }',
    'classic.js': 'window.classic = document.currentScript.src;',
    'module.mjs': "import { value } from './dep.js'; window.moduled = value;",
    'dep.js': "export const value = 'imported';",
    'data.json': '{"answer": 42}',
    'frame.html': '<!doctype html><p id="who"></p><script>who.textContent = self.origin;</script>',
    'run.svg': `<svg xmlns="http://www.w3.org/2000/svg"><script>document.title = 'ran'</script></svg>`,
  };
  for (const [rel, content] of Object.entries(files)) writeFileSync(path.join(dir, rel), content);
  return dir;
}

const FILES = `<p id="styled">Files from a folder</p>
<img id="before" src="before.svg" alt="before">
<img id="after" src="sub%20dir/after%20%231.svg" alt="after">
<link rel="stylesheet" href="style.css">
<script src="classic.js"></script>
<script type="module" src="module.mjs"></script>
<script>fetch('data.json').then((r) => r.json()).then((d) => { window.fetched = d.answer; });</script>`;

const loaded = (inner) => inner.waitForFunction(() => window.moduled && window.fetched
  && [...document.images].every((i) => i.complete && i.naturalWidth > 0));

// What still has to work when the page has a folder: in-page links, history, replies and the followed height.
const WITH_DIR = `<a id="go" href="#far">Jump</a>
<p id="answer"></p>
<div id="late"></div>
<script>
window.addImage = () => document.getElementById('late').append(Object.assign(new Image(), { src: 'before.svg' }));
ccChat.onReplies((replies) => { document.getElementById('answer').textContent = replies.join(); });
</script>`;

const PAIR = `<h3 id="h">Two files from a folder</h3>
<div style="display: flex; flex-wrap: wrap; gap: 12px">
<figure style="margin: 0"><img src="before.svg" alt="before" width="160"><figcaption>before.svg</figcaption></figure>
<figure style="margin: 0"><img src="sub%20dir/after%20%231.svg" alt="after" width="160"><figcaption>sub dir/after #1.svg</figcaption></figure>
</div>`;

const shown = (inner) => inner.waitForFunction(() => document.images.length > 0 && [...document.images].every((i) => i.complete));
const widths = (inner) => inner.evaluate(() => [...document.images].map((i) => i.naturalWidth));

/** Waits until the frame is exactly as tall as its content (`scrollHeight` would also pass a frame that is too tall). */
const fits = (inner, { equals = null, above = 0 } = {}) => inner.waitForFunction(({ equals, above }) =>
  Math.ceil(document.documentElement.getBoundingClientRect().height) === innerHeight
    && (equals === null || innerHeight === equals) && innerHeight > above, { equals, above });
const heightOf = (inner) => inner.evaluate(() => innerHeight);

const luminance = (rgb) => {
  const [r, g, b] = rgb.match(/[\d.]+/g).map(Number);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
};

const failures = [];
const shots = [];

/** Opens the host page and returns `{outer, inner}`: the widget page's frame and the frame the agent's HTML is in. */
async function open(page) {
  await page.goto(hostUrl);
  return frames(page);
}
async function frames(page) {
  const outer = await (await page.waitForSelector('#widget')).contentFrame();
  const inner = await (await outer.waitForSelector('iframe')).contentFrame();
  return { outer, inner };
}
const setDark = (page, dark) => page.evaluate((d) => {
  sessionStorage.dark = d ? '1' : '';
  document.documentElement.classList.toggle('dark', d);
}, dark);

function watch(page) {
  page.on('pageerror', (e) => failures.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') failures.push(m.text()); });
  page.on('request', (r) => { if (!r.url().startsWith(hostUrl) && !r.url().startsWith(cdnUrl) && !r.url().startsWith('about:')) failures.push(`external request: ${r.url()}`); });
}

try {
  await withPage(async (page) => {
    watch(page);

    // 1. A complete document. The height is declared, so that step 3 has a page that scrolls.
    await show({ html: COMPLETE, title: 'Complete document', height: 300 });
    let { inner } = await open(page);
    await inner.waitForFunction(() => window.log?.includes('load'));
    assert.deepEqual(await inner.evaluate(() => window.log), ['head', 'after-library', 'body-end', 'defer', 'module', 'DOMContentLoaded', 'load']);
    assert.equal(await inner.evaluate(() => document.compatMode), 'CSS1Compat');
    assert.deepEqual(await inner.evaluate(() => [document.documentElement.className, document.documentElement.lang]), ['own', 'nl']);
    assert.equal(await inner.evaluate(() => getComputedStyle(document.getElementById('styled')).borderTopWidth), '7px', 'the cross-origin stylesheet applies');

    // 3. A normal document: an in-page link scrolls, and history works.
    await inner.click('#go');
    await inner.waitForFunction(() => window.scrollY > 0);
    assert.equal(await inner.locator('#far').textContent(), 'Far down.');
    assert.equal(await inner.evaluate(() => { history.replaceState(null, '', '#replaced'); return location.hash; }), '#replaced');

    // 2. A fragment.
    await show({ html: FRAGMENT, title: 'Fragment' });
    ({ inner } = await open(page));
    await inner.waitForFunction(() => window.ran);
    assert.equal(await inner.evaluate(() => document.compatMode), 'CSS1Compat');

    // 4. With no colours set the text follows the host, live.
    const textColor = () => inner.evaluate(() => getComputedStyle(document.getElementById('h')).color);
    assert.ok(luminance(await textColor()) < 0.3, 'dark text in light');
    await inner.evaluate(() => { document.body.dataset.marker = '1'; });
    await setDark(page, true);
    await inner.waitForFunction(() => getComputedStyle(document.documentElement).colorScheme === 'dark');
    assert.ok(luminance(await textColor()) > 0.7, 'light text in dark');
    assert.equal(await inner.evaluate(() => document.body.dataset.marker), '1', 'no reload on a theme change');

    // 8. The same call again redraws nothing.
    await page.evaluate(() => window.postCall());
    await page.evaluate(() => new Promise((r) => setTimeout(r, 200)));
    assert.equal(await inner.evaluate(() => document.body.dataset.marker), '1', 'the page was not redrawn');
    await setDark(page, false);
    await inner.waitForFunction(() => getComputedStyle(document.documentElement).colorScheme === 'light');

    // A page's own scheme wins.
    await show({ html: '<style>:root { color-scheme: light; }</style><p id="h">Own scheme</p>', title: 'Own scheme' });
    await setDark(page, true);
    ({ inner } = await open(page));
    await inner.waitForSelector('#h');
    assert.equal(await inner.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'light');
    await setDark(page, false);

    // 6. The chat is the storage: a new backend on an empty store serves the same page.
    await show({ html: '<p id="kept">Still here</p>', title: 'Durable' });
    ({ inner } = await open(page));
    await inner.waitForSelector('#kept');
    const before = backend.url;
    await backend.close();
    backend = await boot();
    assert.notEqual(backend.url, before);
    await page.reload();
    ({ inner } = await frames(page));
    assert.equal(await inner.locator('#kept').textContent(), 'Still here');

    // 7. A library that never answers.
    await show({ html: `<p id="before">Before the slow library</p><script src="${cdnUrl}/hang.js"></script><p>After</p>`, title: 'Slow library' });
    let outer;
    ({ outer, inner } = await open(page));
    await inner.locator('#before').waitFor({ state: 'visible' });
    await outer.waitForFunction(() => performance.getEntriesByType('navigation')[0].loadEventEnd > 0, null, { timeout: 5000 });

    // 9. A page sends an answer back.
    await show({ html: ASK, title: 'Ask' });
    ({ outer, inner } = await open(page));
    const yes = () => inner.getByRole('button', { name: 'Yes' });
    await yes().waitFor();
    assert.equal(await inner.getByRole('button').count(), 2);
    assert.deepEqual(await inner.evaluate(() => window.atLoad), []);
    const shoot = async (name) => {
      const file = path.join(outDir, `${name}.png`);
      await page.screenshot({ path: file, animations: 'disabled' });
      shots.push(file);
    };
    await shoot('show-ask-open');

    await inner.fill('#note', 'typed');
    await inner.evaluate(() => { window.marker = 'kept'; });
    current.refuse = 'SESSION_NOT_LIVE';
    await yes().click();
    await inner.getByText('Not sent: SESSION_NOT_LIVE').waitFor();
    assert.ok(await yes().isEnabled());
    assert.ok(await inner.getByRole('button', { name: 'No' }).isEnabled());
    assert.deepEqual(current.replies, []);

    current.refuse = null;
    current.sends = 0;
    await yes().dblclick();
    await inner.getByText('Answered: Yes').waitFor();
    assert.equal(current.sends, 1);
    assert.deepEqual(current.replies, ['Yes']);
    assert.equal(await inner.inputValue('#note'), 'typed');
    assert.equal(await inner.evaluate(() => window.marker), 'kept');
    assert.equal(await outer.locator('iframe').count(), 1);
    await shoot('show-ask-answered');

    await page.reload();
    ({ inner } = await frames(page));
    await inner.getByText('Answered: Yes').waitFor();
    assert.equal(await inner.getByRole('button').count(), 0);
    assert.deepEqual(await inner.evaluate(() => window.atLoad), ['Yes']);
    assert.equal(current.sends, 1);
  });

  await withPage(async (page) => {
    watch(page);
    // 11. A page shown with `dir` loads its files by relative URL, on the cc host and on another System.
    for (const project of ['demo', 'far']) {
      await show({ html: FILES, title: `Files (${project})`, dir: folder(project) }, project);
      const { inner } = await open(page);
      await loaded(inner);
      assert.equal(await inner.evaluate(() => document.baseURI), `${hostUrl}${MOUNT}${current.widget.path}`);
      assert.deepEqual(await inner.evaluate(() => [window.moduled, window.fetched, window.classic === new URL('classic.js', document.baseURI).href]), ['imported', 42, true]);
      const styled = await inner.locator('#styled').evaluate((e) => [getComputedStyle(e).borderTopWidth, getComputedStyle(e).backgroundImage]);
      assert.equal(styled[0], '7px');
      const background = /url\("(.*)"\)/.exec(styled[1])[1];
      assert.equal(await inner.evaluate(async (u) => (await fetch(u)).status, background), 200, "the stylesheet's url() resolves");
      assert.deepEqual(await inner.evaluate(() => [...document.images].map((i) => i.naturalWidth)), [160, 120]);
    }
  });

  // 12. With `dir` everything else still works.
  await withPage(async (page) => {
    watch(page);
    await show({ html: `${WITH_DIR}<div style="height: 900px"></div><p id="far">Far down.</p>`, title: 'With a folder', dir: folder('with-dir'), height: 300 });
    let { inner } = await open(page);
    await inner.evaluate(() => { window.marker = 'kept'; });
    await inner.click('#go');
    await inner.waitForFunction(() => window.scrollY > 0);
    assert.equal(await inner.locator('#far').textContent(), 'Far down.');
    assert.equal(await inner.evaluate(() => { history.replaceState(null, '', '#replaced'); return location.hash; }), '#replaced');
    await inner.evaluate(() => window.ccChat.reply('Yes'));
    await inner.waitForFunction(() => document.getElementById('answer').textContent === 'Yes');
    assert.equal(await inner.evaluate(() => window.marker), 'kept', 'neither the link nor the reply redrew the page');

    await show({ html: WITH_DIR, title: 'Follows its height', dir: folder('follows') });
    ({ inner } = await open(page));
    await inner.waitForSelector('#go');
    await fits(inner);
    const before = await heightOf(inner);
    await inner.evaluate(() => window.addImage());
    await inner.waitForFunction(() => document.querySelector('img').naturalHeight > 0);
    await fits(inner, { above: before + 90 });
  });

  // 13. The files are live. Not watched: the deleted file is a 404.
  await withPage(async (page) => {
    for (const project of ['demo', 'far']) {
      const dir = folder(`live-${project}`);
      await show({ html: '<p id="h">Live</p><img src="before.svg" alt="before">', title: 'Live', dir }, project);
      let { inner } = await open(page);
      await shown(inner);
      assert.deepEqual(await widths(inner), [160]);
      const reload = async () => {
        await page.reload();
        ({ inner } = await frames(page));
        await inner.waitForSelector('#h');
        await shown(inner);
      };
      writeFileSync(path.join(dir, 'before.svg'), svg(200, 100, 'seagreen'));
      await reload();
      assert.deepEqual(await widths(inner), [200], 'the changed file');
      rmSync(path.join(dir, 'before.svg'));
      await reload();
      assert.deepEqual(await widths(inner), [0], 'the deleted file');
      assert.equal(await inner.locator('#h').textContent(), 'Live');
      writeFileSync(path.join(dir, 'before.svg'), svg(140, 100, 'indigo'));
      await backend.close();
      backend = await boot();
      await reload();
      assert.deepEqual(await widths(inner), [140], 'a new backend serves the same address');
    }
  });

  // 14. Another website cannot open a file of the folder. Not watched: the 403 is the point.
  await withPage(async (page) => {
    await show({ html: '<p>x</p>', title: 'Target', dir: folder('target') });
    const target = `${hostUrl}${MOUNT}${current.widget.path}run.svg`;
    CDN_FILES['/other-site.html'] = ['text/html', `<!doctype html><a href="${target}">open</a>`];
    for (const [origin, site] of [[cdnUrl, 'same-site'], [cdnUrl.replace('127.0.0.1', 'localhost'), 'cross-site']]) {
      await page.goto(`${origin}/other-site.html`);
      const [response] = await Promise.all([page.waitForResponse(target), page.click('a')]);
      assert.equal((await response.request().allHeaders())['sec-fetch-site'], site);
      assert.equal(response.status(), 403, site);
    }
  });

  // 15. No Sec-Fetch-Site: files still load, and a file opened as a document is cut off from cc's origin.
  await withPage(async (page) => {
    watch(page);
    for (const project of ['demo', 'far']) {
      const dir = folder(`plain-http-${project}`);
      const html = `${FILES}<iframe id="nested" src="frame.html"></iframe>`;
      const nestedOrigin = async () => {
        const { inner } = await open(page);
        await loaded(inner);
        const nested = await (await inner.waitForSelector('#nested')).contentFrame();
        await nested.waitForFunction(() => document.getElementById('who')?.textContent);
        return nested.locator('#who').textContent();
      };
      await show({ html, title: 'With the header', dir }, project);
      assert.equal(await nestedOrigin(), hostUrl);
      stripFetchSite = true;
      try {
        await show({ html, title: 'Without the header', dir }, project);
        assert.equal(await nestedOrigin(), 'null');
      } finally {
        stripFetchSite = false;
      }
    }
  });

  // 10. With no height the space follows the page.
  for (const [viewport, narrower] of [[{ width: 900, height: 700 }, { width: 600, height: 700 }], [{ width: 360, height: 740 }, { width: 300, height: 740 }]]) {
    await withPage(async (page) => {
      watch(page);
      for (const [title, html] of [['Whole document', `<!DOCTYPE html><html><head><title>t</title></head><body>${GROWING}</body></html>`], ['Fragment', GROWING]]) {
        await page.setViewportSize(viewport);
        await show({ html, title });
        const { inner } = await open(page);
        await inner.waitForSelector('#answer', { state: 'attached' });
        await fits(inner);
        await inner.evaluate(() => window.addBlock());
        await fits(inner);
        await inner.evaluate(() => window.addImage());
        await inner.waitForFunction(() => document.querySelector('img').naturalHeight > 0);
        await fits(inner);
        const closed = await heightOf(inner);
        await inner.click('summary');
        await fits(inner, { above: closed });
        await inner.click('summary');
        await fits(inner, { equals: closed });
        await inner.evaluate(() => window.ccChat.reply('Yes'));
        await inner.getByText('Answered: Yes').waitFor();
        await fits(inner, { above: closed });
        const wide = await heightOf(inner);
        await page.setViewportSize(narrower);
        await fits(inner, { above: wide });
      }
    }, { viewport });
  }

  // 5 and the screenshots: desktop and phone, light and dark.
  for (const [vname, viewport] of [['desktop', { width: 900, height: 700 }], ['phone', { width: 360, height: 740 }]]) {
    for (const scheme of ['light', 'dark']) {
      await withPage(async (page) => {
        watch(page);
        await page.addInitScript((s) => { if (window === window.top) sessionStorage.dark = s === 'dark' ? '1' : ''; }, scheme);
        await page.emulateMedia({ colorScheme: scheme });
        for (const [name, html, dir] of [['show-document', COMPLETE], ['show-fragment', FRAGMENT], ['show-files', PAIR, folder(`shot-${vname}-${scheme}`)]]) {
          await show({ html, title: name, ...(dir && { dir }) });
          const { inner } = await open(page);
          await inner.waitForLoadState('load');
          await inner.waitForSelector(name === 'show-document' ? '#far' : '#h', { state: 'attached' });
          await fits(inner);
          if (dir) {
            await shown(inner);
            assert.deepEqual(await widths(inner), [160, 120]);
            await fits(inner);
          }
          if (name === 'show-fragment') {
            assert.ok(await inner.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `fragment overflows at ${vname}`);
          }
          const file = path.join(outDir, `${name}-${vname}-${scheme}.png`);
          await page.screenshot({ path: file, animations: 'disabled', fullPage: true });
          shots.push(file);
        }
      }, { viewport });
    }
  }
  assert.deepEqual(failures, []);
  console.log(`show.mjs passed; ${shots.length} screenshots in ${outDir}`);
} finally {
  await backend.close();
  rmSync(folders, { recursive: true, force: true });
  for (const s of [host, cdn, conductor]) { s.close(); s.closeAllConnections(); }
}
