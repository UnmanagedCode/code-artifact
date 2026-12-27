// Pins show_artifact: the widget reply and its defaults and limits, that it stores nothing, and the page cc frames.
import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { PLUGIN_ID } from '../src/links.js';
import { fixtureFile, publish, startApp } from './_helpers.mjs';

const ARGS = { html: '<p>hello</p>', title: 'A diagram' };
const DEFAULT_WIDGET = { version: 1, path: '/widget/show', title: 'A diagram', fit: 'stretch' };

/** show_artifact as cc calls it from a session: a text call that offers widgets. */
const show = async (app, args = ARGS) => (await app.mcp('show_artifact', args, undefined, 'text', { widgetVersion: 1 })).data;

test('html and title alone answer {text, widget} with no width or height', async (t) => {
  const app = await startApp(t);
  const reply = await show(app);
  assert.deepEqual(Object.keys(reply).sort(), ['text', 'widget']);
  assert.match(reply.text, /A diagram/);
  assert.deepEqual(reply.widget, DEFAULT_WIDGET);
});

test('each fit gives its widget with a given height; scale and fixed get the default width', async (t) => {
  const app = await startApp(t);
  assert.deepEqual((await show(app, { ...ARGS, fit: 'stretch', width: 900, height: 200 })).widget, { ...DEFAULT_WIDGET, height: 200 });
  for (const fit of ['scale', 'fixed']) {
    assert.deepEqual((await show(app, { ...ARGS, fit })).widget, { ...DEFAULT_WIDGET, fit, width: 720 });
    assert.deepEqual((await show(app, { ...ARGS, fit, width: 300, height: 200 })).widget, { ...DEFAULT_WIDGET, fit, width: 300, height: 200 });
  }
});

test('values at each limit pass', async (t) => {
  const app = await startApp(t);
  for (const [width, height] of [[40, 20], [2000, 2000]]) {
    assert.deepEqual((await show(app, { ...ARGS, fit: 'fixed', width, height })).widget, { ...DEFAULT_WIDGET, fit: 'fixed', width, height });
  }
  const title = 'x'.repeat(120);
  assert.equal((await show(app, { html: 'x', title })).widget.title, title);
});

test('a value past a limit, an unknown key, a blank title and an empty html are INVALID_ARGUMENT', async (t) => {
  const app = await startApp(t);
  const bad = [
    { ...ARGS, width: 39 }, { ...ARGS, width: 2001 }, { ...ARGS, height: 19 }, { ...ARGS, height: 2001 }, { ...ARGS, height: 100.5 }, { ...ARGS, height: null },
    { ...ARGS, title: 'x'.repeat(121) }, { ...ARGS, title: ' \n ' }, { ...ARGS, title: '' }, { ...ARGS, html: '' }, { ...ARGS, html: 5 },
    { ...ARGS, fit: 'cover' }, { ...ARGS, extra: 1 }, { title: 'x' }, { html: 'x' },
  ];
  for (const args of bad) {
    const reply = await show(app, args);
    assert.equal(reply.code, 'INVALID_ARGUMENT', JSON.stringify(args).slice(0, 80));
    assert.ok(!('widget' in reply));
  }
});

test('a json call answers {structured} alone, even when it offers widgetVersion', async (t) => {
  const app = await startApp(t);
  const { data } = await app.mcp('show_artifact', ARGS, undefined, 'json', { widgetVersion: 1 });
  assert.deepEqual(Object.keys(data), ['structured']);
});

test('a call that offers no widgetVersion is WIDGETS_UNSUPPORTED, even with bad arguments, and has no widget', async (t) => {
  const app = await startApp(t);
  for (const args of [ARGS, { bogus: 1 }]) {
    const { data } = await app.mcp('show_artifact', args, undefined, 'text');
    assert.equal(data.code, 'WIDGETS_UNSUPPORTED');
    assert.ok(!('widget' in data));
  }
});

test('it works with the store unconfigured', async (t) => {
  const app = await startApp(t, { unconfigured: true });
  assert.deepEqual((await show(app)).widget, DEFAULT_WIDGET);
});

test('a call leaves the store tree and list_artifacts unchanged', async (t) => {
  const app = await startApp(t);
  await publish(app, { path: await fixtureFile(t, 'a.md', '# one'), title: 'Doc' });
  const snapshot = async () => ({
    tree: (await fsp.readdir(app.storeDir, { recursive: true })).sort(),
    list: (await app.mcp('list_artifacts', {})).data,
  });
  const before = await snapshot();
  await show(app);
  assert.deepEqual(await snapshot(), before);
});

test('html of 1 MB is accepted', async (t) => {
  const app = await startApp(t);
  assert.deepEqual((await show(app, { ...ARGS, html: 'x'.repeat(1024 * 1024) })).widget, DEFAULT_WIDGET);
});

test('GET widget/show answers without a store, only cc\'s origin may frame it, and the query changes nothing', async (t) => {
  const app = await startApp(t, { unconfigured: true });
  const plain = await app.get('/widget/show');
  assert.equal(plain.status, 200);
  assert.equal(plain.headers.get('content-security-policy'), "frame-ancestors 'self'");
  const queried = await app.get('/widget/show?html=%3Cscript%3Ealert(1)%3C%2Fscript%3E&title=x');
  assert.equal(queried.text, plain.text);
});

test('the widget path reaches the page under the mount, and the page reaches cc\'s bridge from there', async (t) => {
  const app = await startApp(t);
  const mount = `/plugins/${PLUGIN_ID}`;
  // With `dir` the page is served two levels deeper.
  for (const args of [ARGS, { ...ARGS, dir: path.dirname(await fixtureFile(t, 'a.txt', 'x')) }]) {
    const { widget } = await show(app, args);
    const url = new URL(`${mount}${widget.path}`, 'http://cc.test');
    const page = await app.get(url.pathname.slice(mount.length));
    assert.equal(page.status, 200);
    const bridge = /<script src="([^"]*pluginBridge\.js)"/.exec(page.text)[1];
    assert.equal(new URL(bridge, url).pathname, '/pluginBridge.js');
    const own = /<script src="([^"]*_page\/show\.js)"/.exec(page.text)[1];
    assert.equal((await app.get(new URL(own, url).pathname.slice(mount.length))).status, 200);
  }
});

test('GET _page/show.js serves assets/show.js as JavaScript', async (t) => {
  const app = await startApp(t, { unconfigured: true });
  const res = await app.get('/_page/show.js');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /javascript/);
  assert.equal(res.text, await fsp.readFile(new URL('../assets/show.js', import.meta.url), 'utf8'));
});

/** assets/show.js run against a fake DOM and a fake ccBridge. `onFirstWrite(window)` runs as a page's first script would. */
async function widgetPage(onFirstWrite = () => {}) {
  const frames = [], sent = [];
  let draw, answer = { ok: true };
  const createElement = () => {
    const window = {};
    const doc = {
      writes: 0,
      open() { this.followed = false; },
      write() {
        if (this.writes++ > 0) return;
        this.followedAtFirstWrite = this.followed;
        onFirstWrite(window, frames.length);
      },
      close() {},
      querySelector: () => ({}),
    };
    const frame = { contentWindow: window, contentDocument: doc, remove() {} };
    frames.push(frame);
    return frame;
  };
  vm.runInNewContext(await fsp.readFile(new URL('../assets/show.js', import.meta.url), 'utf8'), {
    window: {
      ccBridge: {
        onToolCall: (fn) => { draw = fn; },
        sendReply: async (text) => { sent.push(text); return answer; },
        followHeightOf: (frame) => { frame.contentDocument.followed = true; },
      },
    },
    document: { documentElement: { classList: { contains: () => false } }, createElement, body: { appendChild() {} } },
    MutationObserver: class { observe() {} },
  });
  return {
    frames,
    sent,
    push: (replies, html = '<p>page</p>') => draw({ arguments: { html, title: 't' }, replies }),
    answerWith: (next) => { answer = next; },
  };
}

test('the page\'s first script has ccChat, and onReplies answers it at once', async () => {
  const seen = [];
  const page = await widgetPage((window) => window.ccChat.onReplies((replies) => seen.push(replies)));
  page.push(['earlier']);
  assert.deepEqual(seen, [['earlier']]);
});

test('a new reply reaches every subscriber without a redraw', async () => {
  const seen = [], second = [], late = [];
  const page = await widgetPage((window) => {
    window.ccChat.onReplies((replies) => seen.push(replies));
    window.ccChat.onReplies((replies) => second.push(replies));
  });
  page.push([]);
  const [frame] = page.frames;
  const writes = frame.contentDocument.writes;
  page.push(['yes']);
  assert.equal(page.frames.length, 1);
  assert.equal(frame.contentDocument.writes, writes);
  assert.deepEqual(seen, [[], ['yes']]);
  assert.deepEqual(second, [[], ['yes']]);
  frame.contentWindow.ccChat.onReplies((replies) => late.push(replies));
  assert.deepEqual(late, [['yes']]);
});

test('reply sends once and gives back cc\'s answer', async () => {
  const page = await widgetPage();
  page.push([]);
  const { ccChat } = page.frames[0].contentWindow;
  for (const answer of [{ ok: true }, { ok: false, code: 'SESSION_NOT_LIVE' }]) {
    page.answerWith(answer);
    page.sent.length = 0;
    assert.deepEqual(await ccChat.reply('x'), answer);
    assert.deepEqual(page.sent, ['x']);
  }
});

test('other html draws a new frame and drops the old page\'s subscribers', async () => {
  const seen = [];
  const page = await widgetPage((window, frame) => window.ccChat.onReplies((replies) => seen.push([frame, replies.length])));
  page.push([]);
  page.push([], '<p>other</p>');
  page.push(['yes'], '<p>other</p>');
  assert.equal(page.frames.length, 2);
  assert.deepEqual(seen, [[1, 0], [2, 0], [2, 1]]);
});

test('cc\'s bridge follows each drawn page from before its first write', async () => {
  const page = await widgetPage();
  page.push([], '<p>one</p>');
  page.push([], '<p>two</p>');
  assert.deepEqual(page.frames.map((frame) => frame.contentDocument.followedAtFirstWrite), [true, true]);
});

test('the tool description names exactly the ccChat functions a page gets', async () => {
  const page = await widgetPage();
  page.push([]);
  const manifest = JSON.parse(await fsp.readFile(new URL('../conductor.plugin.json', import.meta.url), 'utf8'));
  const { description } = manifest.mcp.tools.find((tool) => tool.name === 'show_artifact');
  const named = new Set([...description.matchAll(/ccChat\.(\w+)/g)].map((m) => m[1]));
  assert.deepEqual([...named].sort(), Object.keys(page.frames[0].contentWindow.ccChat).sort());
});
