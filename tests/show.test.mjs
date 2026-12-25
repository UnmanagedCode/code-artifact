// Pins show_artifact: the widget reply and its defaults and limits, that it stores nothing, and the page cc frames.
import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PLUGIN_ID } from '../src/links.js';
import { fixtureFile, publish, startApp } from './_helpers.mjs';

const ARGS = { html: '<p>hello</p>', title: 'A diagram' };
const DEFAULT_WIDGET = { version: 1, path: '/widget/show', title: 'A diagram', fit: 'stretch', height: 400 };

/** show_artifact as cc calls it from a session: a text call that offers widgets. */
const show = async (app, args = ARGS) => (await app.mcp('show_artifact', args, undefined, 'text', { widgetVersion: 1 })).data;

test('html and title alone answer {text, widget} with the defaults and no width', async (t) => {
  const app = await startApp(t);
  const reply = await show(app);
  assert.deepEqual(Object.keys(reply).sort(), ['text', 'widget']);
  assert.match(reply.text, /A diagram/);
  assert.deepEqual(reply.widget, DEFAULT_WIDGET);
});

test('each fit gives its widget; scale and fixed get the default width', async (t) => {
  const app = await startApp(t);
  assert.deepEqual((await show(app, { ...ARGS, fit: 'stretch', width: 900 })).widget, DEFAULT_WIDGET);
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
    { ...ARGS, width: 39 }, { ...ARGS, width: 2001 }, { ...ARGS, height: 19 }, { ...ARGS, height: 2001 }, { ...ARGS, height: 100.5 },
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
  const { widget } = await show(app);
  const mount = `/plugins/${PLUGIN_ID}`;
  const url = new URL(`${mount}${widget.path}`, 'http://cc.test');
  const page = await app.get(url.pathname.slice(mount.length));
  assert.equal(page.status, 200);
  const bridge = /<script src="([^"]*pluginBridge\.js)"/.exec(page.text)[1];
  assert.equal(new URL(bridge, url).pathname, '/pluginBridge.js');
  const own = /<script src="([^"]*_page\/show\.js)"/.exec(page.text)[1];
  assert.equal((await app.get(new URL(own, url).pathname.slice(mount.length))).status, 200);
});

test('GET _page/show.js serves assets/show.js as JavaScript', async (t) => {
  const app = await startApp(t, { unconfigured: true });
  const res = await app.get('/_page/show.js');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /javascript/);
  assert.equal(res.text, await fsp.readFile(new URL('../assets/show.js', import.meta.url), 'utf8'));
});
