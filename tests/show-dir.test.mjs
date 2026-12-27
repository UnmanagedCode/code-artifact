// Pins show_artifact's `dir`: the call's checks, the address in the widget path and the files served beneath it. A "remote"
// project reaches them through a fake `/api/exec` that runs the real scripts on this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { REMOTE_FILE_MAX, REMOTE_READS } from '../src/folders.js';
import { runExec } from './_fakeExec.mjs';
import { deadUrl, fakeCc, startApp, tmp, writeTree } from './_helpers.mjs';

const PLACEMENTS = { here: { system: 'local', remoteId: null }, far: { system: 'docker', remoteId: 'box' }, ssh: { system: 'ssh', remoteId: null } };
const BOTH = ['here', 'far'];
// NUL and bytes that are not UTF-8.
const BYTES = Buffer.from([0x89, 0x50, 0x00, 0xff, 0xfe, 0x0d, 0x0a, 0x00, 0x80]);

async function boot(t, opts = {}) {
  const cc = await fakeCc(t, { placements: PLACEMENTS, ...opts });
  const app = await startApp(t, { ccUrl: cc.url });
  return { cc, app };
}

/** show_artifact with `dir`, as cc calls it from a session of `project`. */
const show = async (app, dir, project) => (await app.mcp('show_artifact', { html: '<p>x</p>', title: 'T', dir }, { sessionId: 's', project }, 'text', { widgetVersion: 1 })).data;

async function open(app, dir, project) {
  const reply = await show(app, dir, project);
  assert.ok(reply.widget, JSON.stringify(reply));
  return reply.widget.path;
}

/** GET with the request line exactly as given and the body as bytes. */
function get(app, requestPath, headers = { 'sec-fetch-site': 'same-origin' }) {
  const { hostname, port } = new URL(app.base);
  return new Promise((resolve, reject) => {
    http.get({ host: hostname, port, path: requestPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

/** The request path of `rel` under `widgetPath`, percent-encoded per segment as a browser would. */
const at = (widgetPath, rel) => widgetPath + rel.split('/').map(encodeURIComponent).join('/');

const fixture = async (t, files, name = 'in') => writeTree(path.join(await tmp(t), name), files);

test('the call\'s path leads to the widget page, and a file beneath it returns its exact bytes', async (t) => {
  const { app } = await boot(t);
  const dir = await fixture(t, { 'shot.bin': BYTES });
  const plain = await get(app, '/widget/show');
  for (const project of BOTH) {
    const widgetPath = await open(app, dir, project);
    assert.match(widgetPath, /^\/widget\/show\/[A-Za-z0-9_-]+\/$/, project);
    const page = await get(app, widgetPath);
    assert.equal(page.status, 200, project);
    assert.equal(page.headers['content-security-policy'], plain.headers['content-security-policy'], project);
    assert.ok(page.body.toString().includes('_page/show.js'), project);
    const file = await get(app, `${widgetPath}shot.bin`);
    assert.equal(file.status, 200, project);
    assert.deepEqual(file.body, BYTES, project);
  }
});

test('subfolders and names with a space, %, #, non-ASCII letters, a leading dot or dash load', async (t) => {
  const { app } = await boot(t);
  const names = ['sub/deeper/x.txt', 'a b.txt', '100%.txt', '#1.txt', 'ünï 中.txt', '.hidden', 'q?.txt', '-n', '--help', '-rf.txt'];
  const dir = await fixture(t, Object.fromEntries(names.map((n) => [n, `content of ${n}`])));
  for (const project of BOTH) {
    const widgetPath = await open(app, dir, project);
    for (const name of names) {
      const res = await get(app, at(widgetPath, name));
      assert.equal(res.status, 200, `${project} ${name}`);
      assert.equal(res.body.toString(), `content of ${name}`, `${project} ${name}`);
    }
  }
});

test('an index.html is served when asked for by name; only the bare address is the widget page', async (t) => {
  const { app } = await boot(t);
  const dir = await fixture(t, { 'index.html': 'the folder\'s own', 'sub/index.html': 'the subfolder\'s own' });
  for (const project of BOTH) {
    const widgetPath = await open(app, dir, project);
    assert.equal((await get(app, `${widgetPath}index.html`)).body.toString(), 'the folder\'s own', project);
    assert.equal((await get(app, `${widgetPath}sub/index.html`)).body.toString(), 'the subfolder\'s own', project);
    assert.ok((await get(app, widgetPath)).body.toString().includes('_page/show.js'), project);
  }
});

test('files are live: a change is served even against the old ETag, and a deleted file is a 404', async (t) => {
  const { app } = await boot(t);
  for (const project of BOTH) {
    const dir = await fixture(t, { 'a.txt': 'one' });
    const url = `${await open(app, dir, project)}a.txt`;
    const first = await get(app, url);
    assert.equal(first.headers['cache-control'], 'no-cache', project);
    const revalidate = { 'sec-fetch-site': 'same-origin', 'if-none-match': first.headers.etag };
    assert.equal((await get(app, url, revalidate)).status, 304, project);
    await fsp.writeFile(path.join(dir, 'a.txt'), 'another');
    const changed = await get(app, url, revalidate);
    assert.deepEqual([changed.status, changed.body.toString()], [200, 'another'], project);
    await fsp.rm(path.join(dir, 'a.txt'));
    assert.equal((await get(app, url)).status, 404, project);
  }
});

test('nothing outside dir is served, and an inside symlink is', async (t) => {
  const { app } = await boot(t);
  const base = await tmp(t);
  await writeTree(base, { secret: 'SECRET', 'in-evil/x': 'EVIL', 'in/real.txt': 'ok', 'in/sub/': '' });
  const dir = path.join(base, 'in');
  await fsp.symlink(path.join(base, 'secret'), path.join(dir, 'out-link'));
  await fsp.symlink(base, path.join(dir, 'out-dir'));
  await fsp.symlink('../in-evil/x', path.join(dir, 'evil-link'));
  await fsp.symlink('real.txt', path.join(dir, 'in-link'));
  const refused = ['../secret', '%2e%2e/secret', '..%2fsecret', 'sub/%2e%2e/%2e%2e/secret', 'out-link', 'out-dir/secret',
    '../in-evil/x', 'evil-link', 'sub', 'sub/', '.', 'nope', 'real.txt/', `%2f${path.join(base, 'secret').slice(1)}`];
  for (const project of BOTH) {
    const widgetPath = await open(app, dir, project);
    for (const sub of refused) {
      const res = await get(app, widgetPath + sub);
      assert.equal(res.status, 404, `${project} ${sub}`);
      assert.doesNotMatch(res.body.toString(), /SECRET|EVIL/, `${project} ${sub}`);
    }
    const linked = await get(app, `${widgetPath}in-link`);
    assert.deepEqual([linked.status, linked.body.toString()], [200, 'ok'], project);
  }
});

test('a folder that has gone since the call serves nothing, not even a name that exists from "/"', async (t) => {
  const { app } = await boot(t);
  await fsp.access('/etc/passwd');
  for (const project of BOTH) {
    const dir = await fixture(t, { 'a.txt': 'x' });
    const widgetPath = await open(app, dir, project);
    assert.equal((await get(app, `${widgetPath}a.txt`)).status, 200, project);
    await fsp.rm(dir, { recursive: true });
    for (const name of ['a.txt', 'etc/passwd']) {
      const res = await get(app, widgetPath + name);
      assert.equal(res.status, 404, `${project} ${name}`);
      assert.doesNotMatch(res.body.toString(), /root:/, `${project} ${name}`);
    }
  }
});

test('a dir that is a symlink to a folder serves its files', async (t) => {
  const { app } = await boot(t);
  const base = await fixture(t, { 'real/a.txt': 'through the link', 'real/sub/b.txt': 'below' });
  const link = path.join(base, 'link');
  await fsp.symlink('real', link);
  for (const project of BOTH) {
    const widgetPath = await open(app, link, project);
    for (const [name, content] of [['a.txt', 'through the link'], ['sub/b.txt', 'below']]) {
      const res = await get(app, widgetPath + name);
      assert.deepEqual([res.status, res.body.toString()], [200, content], `${project} ${name}`);
    }
  }
});

test('dir "/" serves the files beneath it', async (t) => {
  const { app } = await boot(t);
  const dir = await fixture(t, { 'a.txt': 'from the root' });
  for (const project of BOTH) {
    const res = await get(app, at(await open(app, '/', project), `${(await fsp.realpath(dir)).slice(1)}/a.txt`));
    assert.deepEqual([res.status, res.body.toString()], [200, 'from the root'], project);
  }
});

test('a missing dir, a file and a relative path are refused at the call, naming the path', async (t) => {
  const { app } = await boot(t);
  const base = await fixture(t, { 'file.txt': 'x' });
  const cases = [
    [path.join(base, 'nope'), 'PATH_NOT_FOUND'],
    [path.join(base, 'file.txt', 'under'), 'PATH_NOT_FOUND'],
    [path.join(base, 'file.txt'), 'INVALID_ARGUMENT'],
    ['relative/shots', 'PATH_NOT_ABSOLUTE'],
  ];
  for (const project of BOTH) {
    for (const [dir, code] of cases) {
      const reply = await show(app, dir, project);
      assert.equal(reply.code, code, `${project} ${dir}`);
      assert.ok(!('widget' in reply));
      assert.ok(reply.error.includes(dir), reply.error);
      assert.equal(reply.error.includes('"docker"'), project === 'far', reply.error);
    }
  }
});

// Root reads past permission bits.
const AS_ROOT = process.getuid() === 0 && 'runs as root, which ignores permission bits';

test('an unreadable file is a 404', { skip: AS_ROOT }, async (t) => {
  const { app } = await boot(t);
  const dir = await fixture(t, { 'locked.txt': 'x' });
  await fsp.chmod(path.join(dir, 'locked.txt'), 0o000);
  for (const project of BOTH) {
    assert.equal((await get(app, `${await open(app, dir, project)}locked.txt`)).status, 404, project);
  }
});

test('a local dir under a parent that may not be entered is refused at the call, naming the path', { skip: AS_ROOT }, async (t) => {
  const { app } = await boot(t);
  const base = await fixture(t, { 'locked/shots/': '' });
  const locked = path.join(base, 'locked');
  const dir = path.join(locked, 'shots');
  await fsp.chmod(locked, 0o000);
  try {
    const reply = await show(app, dir, 'here');
    assert.equal(reply.code, 'INVALID_ARGUMENT', reply.error);
    assert.ok(reply.error.includes(dir) && reply.error.includes('cannot be read'), reply.error);
    assert.ok(!('widget' in reply));
  } finally {
    await fsp.chmod(locked, 0o700); // or the temp dir cannot be removed
  }
});

test('an empty or non-string dir is INVALID_ARGUMENT', async (t) => {
  const { app } = await boot(t);
  for (const dir of ['', 5, null]) assert.equal((await show(app, dir, 'here')).code, 'INVALID_ARGUMENT', JSON.stringify(dir));
});

test('a name that reads as shell code runs nothing and reaches the script only as an argument', async (t) => {
  const { app, cc } = await boot(t);
  const marker = path.join(await tmp(t), 'ran');
  const names = [`$(touch ${marker})`, `'; touch ${marker}; '`];
  const dir = await fixture(t, { 'empty/': '' });
  for (const project of BOTH) {
    const widgetPath = await open(app, dir, project);
    for (const name of names) {
      assert.equal((await get(app, `${widgetPath}${encodeURIComponent(name)}`)).status, 404);
      assert.equal((await show(app, `/nope/${name}`, project)).code, 'PATH_NOT_FOUND');
    }
  }
  await assert.rejects(fsp.stat(marker), { code: 'ENOENT' });
  const scripts = new Set(cc.execs.map((b) => b.argv[2]));
  assert.equal(scripts.size, 2, 'the two constant scripts');
  for (const name of names) {
    assert.ok(cc.execs.some((b) => b.argv.slice(4).includes(name)), name);
    assert.ok(cc.execs.some((b) => b.argv.slice(4).includes(`/nope/${name}`)), name);
  }
});

test('Sec-Fetch-Site decides: same-origin runs as authored, another site is refused unread, an unnamed one is sandboxed', async (t) => {
  const { app, cc } = await boot(t);
  const dir = await fixture(t, { 'a.html': '<p>x</p>' });
  for (const project of BOTH) {
    const url = `${await open(app, dir, project)}a.html`;
    const same = await get(app, url, { 'sec-fetch-site': 'same-origin' });
    assert.equal(same.status, 200, project);
    assert.equal(same.headers['content-security-policy'], undefined, project);
    assert.match(same.headers.vary, /Sec-Fetch-Site/);
    const before = cc.execs.length;
    for (const site of ['cross-site', 'same-site']) {
      const res = await get(app, url, { 'sec-fetch-site': site });
      assert.equal(res.status, 403, `${project} ${site}`);
      assert.doesNotMatch(res.body.toString(), /<p>/);
    }
    assert.equal(cc.execs.length, before, 'nothing was read');
    for (const headers of [{ 'sec-fetch-site': 'none' }, {}]) {
      const res = await get(app, url, headers);
      assert.equal(res.status, 200, project);
      assert.equal(res.headers['content-security-policy'], 'sandbox allow-scripts', `${project} ${JSON.stringify(headers)}`);
      assert.match(res.headers.vary, /Sec-Fetch-Site/);
    }
  }
});

test('the content type follows the requested name', async (t) => {
  const { app } = await boot(t);
  const dir = await fixture(t, { 'a.png': BYTES, 'a.svg': '<svg/>', 'a.css': 'p{}', 'a.js': '1', blob: 'p{}' });
  await fsp.symlink('blob', path.join(dir, 'linked.css'));
  const types = { 'a.png': /^image\/png/, 'a.svg': /^image\/svg\+xml/, 'a.css': /^text\/css/, 'a.js': /javascript/, 'linked.css': /^text\/css/, blob: /^application\/octet-stream/ };
  for (const project of BOTH) {
    const widgetPath = await open(app, dir, project);
    for (const [name, type] of Object.entries(types)) {
      const res = await get(app, widgetPath + name);
      assert.match(res.headers['content-type'], type, `${project} ${name}`);
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
    }
  }
});

test('the address survives a restart: a second backend on another store serves it', async (t) => {
  const { app, cc } = await boot(t);
  const dir = await fixture(t, { 'a.txt': 'still here' });
  const paths = await Promise.all(BOTH.map((project) => open(app, dir, project)));
  const second = await startApp(t, { ccUrl: cc.url });
  for (const widgetPath of paths) assert.equal((await get(second, `${widgetPath}a.txt`)).body.toString(), 'still here');
});

test('addresses written by hand still decode', async (t) => {
  const { app, cc } = await boot(t);
  const file = (await fsp.realpath(path.join(await fixture(t, { 'a.txt': 'old chat' }), 'a.txt'))).slice(1);
  // ["local",null,"/"] and ["docker","box","/"]
  for (const address of ['WyJsb2NhbCIsbnVsbCwiLyJd', 'WyJkb2NrZXIiLCJib3giLCIvIl0']) {
    assert.equal((await get(app, at(`/widget/show/${address}/`, file))).body.toString(), 'old chat', address);
  }
  assert.equal(cc.execs.length, 1);
});

test('an address that is not one, and a NUL in the file name, are 404', async (t) => {
  const { app, cc } = await boot(t);
  const encode = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const bad = ['x', encode('local'), encode(['local', null]), encode([1, null, '/']), encode(['local', 1, '/']), encode(['local', null, 1])];
  for (const address of bad) assert.equal((await get(app, `/widget/show/${address}/etc/hostname`)).status, 404, address);
  assert.equal((await get(app, `/widget/show/${encode(['local', null, '/'])}`)).status, 404, 'no slash after the address');
  for (const project of BOTH) {
    assert.equal((await get(app, `${await open(app, '/', project)}etc%00`)).status, 404, project);
  }
  assert.equal(cc.execs.filter((b) => b.argv.length > 5).length, 0, 'no read ran');
});

test('files are read on the caller\'s System', async (t) => {
  const { app, cc } = await boot(t, { projects: ['.conduct'] });
  const dir = await fixture(t, { 'a.txt': 'x' });
  for (const project of ['far', 'ssh']) assert.equal((await get(app, `${await open(app, dir, project)}a.txt`)).status, 200);
  const [farCheck, farRead, sshCheck, sshRead] = cc.execs;
  for (const body of [farCheck, farRead]) {
    assert.deepEqual([body.system, body.remoteId, body.cwd, body.encoding, body.maxOutputBytes], ['docker', 'box', '/', 'base64', REMOTE_FILE_MAX]);
  }
  for (const body of [sshCheck, sshRead]) assert.deepEqual([body.system, 'remoteId' in body], ['ssh', false]);
  assert.equal((await get(app, `${await open(app, dir, '.conduct')}a.txt`)).status, 200);
  assert.equal(cc.execs.length, 4, 'the conductor reads locally');
  const asked = cc.calls.length;
  assert.equal((await get(app, `${await open(app, dir, undefined)}a.txt`)).status, 200);
  assert.deepEqual([cc.calls.length, cc.execs.length], [asked, 4], 'a call with no project is local, and cc is not asked');
});

test('standalone, a folder is local', async (t) => {
  const app = await startApp(t);
  const dir = await fixture(t, { 'a.txt': 'alone' });
  assert.equal((await get(app, `${await open(app, dir, 'anything')}a.txt`)).body.toString(), 'alone');
});

test('a local read makes no exec call and answers Range with 206', async (t) => {
  const { app, cc } = await boot(t);
  const dir = await fixture(t, { 'v.bin': 'abcdefgh' });
  const res = await get(app, `${await open(app, dir, 'here')}v.bin`, { 'sec-fetch-site': 'same-origin', range: 'bytes=2-4' });
  assert.deepEqual([res.status, res.body.toString()], [206, 'cde']);
  assert.equal(cc.execs.length, 0);
});

test('a failed remote read is visible: over the limit is 413, a refused exec or a cc that is down is 502', async (t) => {
  let answer = null;
  let dropped = false;
  const exec = (body, res) => {
    if (dropped) res.destroy(); // the location lookup still answers
    return answer ?? runExec(body);
  };
  const { app, cc } = await boot(t, { exec });
  const dir = await fixture(t, { 'a.txt': 'x' });
  const url = `${await open(app, dir, 'far')}a.txt`;
  t.mock.method(console, 'error', () => {});
  const cases = [
    [413, { status: 422, body: { error: 'too big', code: 'EXEC_OUTPUT_TOO_LARGE' } }],
    [502, { status: 502, body: { error: 'the system could not be reached', code: 'SYSTEM_UNREACHABLE' } }],
    [502, { status: 200, body: { exitCode: 1, stdout: '', stderr: '' } }],
  ];
  for (const [status, reply] of cases) {
    answer = reply;
    const res = await get(app, url);
    assert.equal(res.status, status, JSON.stringify(reply));
    assert.match(res.headers['content-security-policy'], /default-src 'none'/, 'an error keeps the plugin CSP');
  }
  answer = cases[1][1];
  const refused = await show(app, dir, 'far');
  assert.equal(refused.code, 'CC_UNREACHABLE');
  assert.match(refused.error, /the system could not be reached/);

  dropped = true;
  const asked = cc.execs.length;
  assert.equal((await get(app, url)).status, 502);
  assert.equal((await show(app, dir, 'far')).code, 'CC_UNREACHABLE');
  assert.equal(cc.execs.length, asked + 2, 'both reached exec');

  const down = await startApp(t, { ccUrl: await deadUrl() });
  assert.equal((await get(down, url)).status, 502);
  assert.equal((await show(down, dir, 'far')).code, 'CC_UNREACHABLE');
  assert.equal((await show(app, dir, 'unknown')).code, 'PROJECT_UNKNOWN');
  assert.ok(cc.execs.length > 0);
});

/** Polls until `done()`, and fails naming `what` after a deadline: the runner's timeout does not stop a polling loop. */
async function until(done, what) {
  const deadline = performance.now() + 10_000;
  while (!done()) {
    if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setImmediate(r));
  }
}

/** A fake exec that holds every read until `release()`, and records which were cut off. */
function heldExec() {
  const held = [];
  const state = { open: false, running: 0, most: 0, cut: [], started: [] };
  const exec = async (body, res) => {
    const file = body.argv[5];
    if (file === undefined || state.open) return runExec(body);
    state.started.push(file);
    state.most = Math.max(state.most, ++state.running);
    res.on('close', () => { if (!res.writableFinished) state.cut.push(file); });
    await new Promise((r) => held.push(r));
    state.running--;
    return runExec(body);
  };
  const release = () => { state.open = true; held.splice(0).forEach((r) => r()); };
  /** Holds reads again after a `release()`, and forgets what was counted. */
  const hold = () => Object.assign(state, { open: false, most: 0, started: [] });
  return { exec, state, release, hold };
}

test('ten remote reads at once run at most REMOTE_READS at a time, and all are answered, burst after burst', async (t) => {
  const { exec, state, release, hold } = heldExec();
  const { app } = await boot(t, { exec });
  const names = Array.from({ length: 10 }, (_, i) => `${i}.txt`);
  const dir = await fixture(t, Object.fromEntries(names.map((n) => [n, n])));
  const widgetPath = await open(app, dir, 'far');
  let received = 0;
  app.server.on('request', () => { received++; });
  for (const burst of ['first', 'second']) {
    hold();
    received = 0;
    const replies = names.map((n) => get(app, widgetPath + n));
    await until(() => received === 10 && state.started.length >= REMOTE_READS, `the ${burst} burst to fill the limit`);
    // Every read the limit allows has started; one more round trip through the server gives a leak the chance to show.
    await get(app, '/api/health');
    assert.equal(state.started.length, REMOTE_READS, burst);
    release();
    assert.deepEqual((await Promise.all(replies)).map((r) => r.body.toString()), names, burst);
    assert.equal(state.most, REMOTE_READS, burst);
  }
});

test('a client that leaves cuts off its running read, and a queued read is never started', async (t) => {
  const { exec, state, release } = heldExec();
  const { app, cc } = await boot(t, { exec });
  const names = ['0', '1', '2', '3', 'queued', 'after'];
  const dir = await fixture(t, Object.fromEntries(names.map((n) => [n, n])));
  const widgetPath = await open(app, dir, 'far');
  const closed = new Set();
  const received = new Set();
  app.server.on('request', (req, res) => {
    const name = req.url.split('/').pop();
    received.add(name);
    res.on('close', () => closed.add(name));
  });
  const { hostname, port } = new URL(app.base);
  const start = (name) => http.get({ host: hostname, port, path: widgetPath + name }).on('error', () => {}).on('response', (res) => res.resume());
  const running = names.slice(0, REMOTE_READS).map(start);
  await until(() => state.started.length === REMOTE_READS, 'the reads to start');
  const queued = start('queued');
  await until(() => received.has('queued'), 'the queued request to arrive');
  queued.destroy();
  await until(() => closed.has('queued'), 'the queued response to close');
  running[0].destroy();
  await until(() => state.cut.includes('0'), 'the running read to be cut off');
  release();
  assert.equal((await get(app, `${widgetPath}after`)).status, 200);
  assert.ok(!cc.execs.some((b) => b.argv[5] === 'queued'));
});

test('the longest folder path that fits works; one byte more is INVALID_ARGUMENT', async (t) => {
  const app = await startApp(t);
  const base = await tmp(t);
  // The widget path is `/widget/show/` + base64url(JSON.stringify(['local', null, dir])) + `/`.
  // 512 is cc's limit on a widget path, written out: cc owns it, and silently drops a longer widget.
  const fits = (dir) => `/widget/show/${Buffer.from(JSON.stringify(['local', null, dir])).toString('base64url')}/`.length <= 512;
  const long = `${base}/${'a'.repeat(200)}/`;
  let dir = `${long}b`;
  while (fits(`${dir}b`)) dir += 'b';
  await writeTree(dir, { 'a.txt': 'deep' });
  await fsp.mkdir(`${dir}b`);
  const widgetPath = await open(app, dir, 'p');
  assert.equal(widgetPath.length, 512);
  assert.equal((await get(app, `${widgetPath}a.txt`)).body.toString(), 'deep');
  const reply = await show(app, `${dir}b`, 'p');
  assert.equal(reply.code, 'INVALID_ARGUMENT');
  assert.ok(!('widget' in reply));
});
