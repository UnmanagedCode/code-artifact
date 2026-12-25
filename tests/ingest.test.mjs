// Pins ingest: byte-identical copies, an untouched source, refusal of unsafe entries with nothing left staged,
// the size caps, tarball extraction, download packing and the reserved v/<n> path.
import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import * as tar from 'tar';
import { execFileSync } from 'node:child_process';
import { inspectSource } from '../src/source.js';
import { resolveKind } from '../src/kinds.js';
import { stageContent } from '../src/ingest.js';
import { assertNoOwner, fixtureDir, fixtureFile, openUnder, packDir, publish, rawTarball, startApp, tmp } from './_helpers.mjs';

const refusal = (code) => (e) => e.code === code;

async function stage(t, source, explicit, limits) {
  const info = await inspectSource(source, explicit, limits);
  const kind = resolveKind(info, explicit);
  const staging = await tmp(t, 'ca-stage-');
  const out = await stageContent(info, kind, staging, limits);
  return { out, staging, kind };
}
const listTree = async (dir) => (await fsp.readdir(dir, { recursive: true })).sort();

test('markdown: the file is copied byte-identically, rendered.html is written, the source is untouched', async (t) => {
  const bytes = Buffer.from([0x23, 0x20, 0x68, 0x69, 0xff, 0x0a]);
  const src = await fixtureFile(t, 'n.md', bytes);
  const before = await fsp.stat(src);
  const { out, staging } = await stage(t, src);
  assert.deepEqual(await fsp.readFile(path.join(staging, 'content', 'n.md')), bytes);
  assert.match(await fsp.readFile(path.join(staging, 'rendered.html'), 'utf8'), /<h1>hi/);
  assert.deepEqual(out, { bytes: bytes.length, files: 1, file: 'n.md' });
  assert.equal((await fsp.stat(src)).mtimeMs, before.mtimeMs);
  assert.deepEqual(await fsp.readFile(src), bytes);
});

test('a markdown source over the cap is TOO_LARGE', async (t) => {
  const src = await fixtureFile(t, 'n.md', 'x'.repeat(100));
  await assert.rejects(stage(t, src, undefined, { maxBytes: 1e9, maxFiles: 100, maxMarkdownBytes: 50 }), refusal('TOO_LARGE'));
});

test('static dir: the tree is copied byte-identically', async (t) => {
  const src = await fixtureDir(t, { 'index.html': 'home', 'css/a.css': 'body{}', 'img/': '' });
  const { out, staging } = await stage(t, src);
  assert.equal(await fsp.readFile(path.join(staging, 'content/css/a.css'), 'utf8'), 'body{}');
  assert.deepEqual(await listTree(path.join(staging, 'content')), ['css', 'css/a.css', 'img', 'index.html']);
  assert.equal(out.files, 2);
  assert.equal(out.bytes, 'home'.length + 'body{}'.length);
});

test('a lone html file is stored as content/index.html', async (t) => {
  const { staging, kind } = await stage(t, await fixtureFile(t, 'page.html', '<p>x</p>'));
  assert.equal(kind, 'static');
  assert.equal(await fsp.readFile(path.join(staging, 'content/index.html'), 'utf8'), '<p>x</p>');
});

test('download: a file is kept as-is; a tarball is kept un-extracted', async (t) => {
  const { out, staging } = await stage(t, await fixtureFile(t, 'd.bin', 'abc'));
  assert.deepEqual(out, { bytes: 3, files: 1, file: 'd.bin' });
  assert.equal(await fsp.readFile(path.join(staging, 'content/d.bin'), 'utf8'), 'abc');
  const dir = await fixtureDir(t, { 'a.txt': 'x', 'b.txt': 'y' }, 'pkg');
  const tgz = await packDir(t, dir, { name: 'pkg.tgz' });
  const r = await stage(t, tgz);
  assert.deepEqual(await listTree(path.join(r.staging, 'content')), ['pkg.tgz']);
});

test('download: a directory is packed as <basename>.tar.gz that holds its files', async (t) => {
  const dir = await fixtureDir(t, { 'a.txt': 'one', 'sub/b.txt': 'two' }, 'bundle');
  const { out, staging } = await stage(t, dir);
  assert.equal(out.file, 'bundle.tar.gz');
  assert.equal(out.files, 2);
  const unpack = await tmp(t);
  await tar.x({ file: path.join(staging, 'content/bundle.tar.gz'), cwd: unpack });
  assert.equal(await fsp.readFile(path.join(unpack, 'sub/b.txt'), 'utf8'), 'two');
});

test('a directory symlink, a file symlink and a fifo are UNSAFE_ENTRY naming the relative path', async (t) => {
  const dir = await fixtureDir(t, { 'index.html': 'x', 'real/f.txt': 'y' });
  await fsp.symlink('real', path.join(dir, 'linkdir'));
  await assert.rejects(stage(t, dir), (e) => e.code === 'UNSAFE_ENTRY' && e.message.includes('linkdir'));
  await fsp.rm(path.join(dir, 'linkdir'));
  await fsp.symlink('/etc/passwd', path.join(dir, 'real/pw'));
  await assert.rejects(stage(t, dir), (e) => e.code === 'UNSAFE_ENTRY' && e.message.includes('real/pw'));
  await fsp.rm(path.join(dir, 'real/pw'));
  execFileSync('mkfifo', [path.join(dir, 'pipe')]);
  await assert.rejects(stage(t, dir), (e) => e.code === 'UNSAFE_ENTRY' && e.message.includes('pipe'));
});

test('a file name with a backslash is UNSAFE_ENTRY', async (t) => {
  const dir = await fixtureDir(t, { 'index.html': 'x', 'a\\b.txt': 'y' });
  await assert.rejects(stage(t, dir), refusal('UNSAFE_ENTRY'));
});

test('a directory past the file or byte cap is TOO_LARGE', async (t) => {
  const dir = await fixtureDir(t, { 'index.html': 'x', 'a.txt': 'yy', 'b.txt': 'zz' });
  await assert.rejects(stage(t, dir, undefined, { maxBytes: 1e9, maxFiles: 2, maxMarkdownBytes: 1e6 }), refusal('TOO_LARGE'));
  await assert.rejects(stage(t, dir, undefined, { maxBytes: 4, maxFiles: 100, maxMarkdownBytes: 1e6 }), refusal('TOO_LARGE'));
});

test('a static tarball is extracted, with the sole top directory stripped', async (t) => {
  const site = await fixtureDir(t, { 'index.html': 'home', 'js/app.js': 'x' }, 'dist');
  const { staging, out } = await stage(t, await packDir(t, site, { wrap: true }));
  assert.deepEqual(await listTree(path.join(staging, 'content')), ['index.html', 'js', 'js/app.js']);
  assert.equal(out.files, 2);
});

test('a static tarball with several root entries keeps its layout', async (t) => {
  const site = await fixtureDir(t, { 'index.html': 'home', 'dist/x.txt': 'x' });
  const { staging } = await stage(t, await packDir(t, site));
  assert.deepEqual(await listTree(path.join(staging, 'content')), ['dist', 'dist/x.txt', 'index.html']);
});

test('tar entries with .., an absolute path, a link, a device or a FIFO are UNSAFE_ENTRY', async (t) => {
  const outside = await tmp(t);
  for (const entry of [
    { name: '../escape.txt', data: 'x' }, { name: '/tmp/ca-escape.txt', data: 'x' },
    { name: 'ln', type: '2', linkname: outside }, { name: 'hl', type: '1', linkname: 'index.html' },
    { name: 'dev', type: '3' }, { name: 'fifo', type: '6' },
  ]) {
    const file = await rawTarball(t, [{ name: 'index.html', data: 'x' }, entry]);
    await assert.rejects(stage(t, file, 'static'), refusal('UNSAFE_ENTRY'), entry.name);
  }
});

test('a static source with a root v/<number> directory is RESERVED_PATH; v/<name> is fine', async (t) => {
  const bad = await fixtureDir(t, { 'index.html': 'x', 'v/1/a.txt': 'y' });
  await assert.rejects(stage(t, bad), refusal('RESERVED_PATH'));
  const ok = await fixtureDir(t, { 'index.html': 'x', 'v/foo/a.txt': 'y', 'a/v/1/b.txt': 'z' });
  await stage(t, ok);
  const tgz = await packDir(t, bad);
  await assert.rejects(stage(t, tgz), refusal('RESERVED_PATH'));
});

/** A copy of the .tar.gz `file` with `change` applied to the tar bytes. */
async function rewriteTar(t, file, change) {
  const out = path.join(await tmp(t), 'changed.tgz');
  await fsp.writeFile(out, zlib.gzipSync(change(zlib.gunzipSync(await fsp.readFile(file)))));
  return out;
}

// Two one-block files: header, data, header, data, end blocks.
const twoFiles = (t) => rawTarball(t, [{ name: 'index.html', data: 'x' }, { name: 'b.txt', data: 'y'.repeat(600) }]);

/** A truncated gzip stream, a tar cut inside a body, and a second header that fails its checksum. */
async function damaged(t) {
  const good = await twoFiles(t);
  const cutGzip = path.join(await tmp(t), 'cut.tgz');
  const bytes = await fsp.readFile(good);
  await fsp.writeFile(cutGzip, bytes.subarray(0, bytes.length - 20));
  return {
    'cut gzip': cutGzip,
    'cut tar': await rewriteTar(t, good, (b) => b.subarray(0, 1024 + 512 + 100)),
    'bad checksum': await rewriteTar(t, good, (b) => { b[1024] ^= 1; return b; }),
  };
}

test('the listing alone, and the ingest, refuse a truncated or damaged tarball as BAD_ARCHIVE', async (t) => {
  for (const [what, file] of Object.entries(await damaged(t))) {
    await assert.rejects(inspectSource(file, 'static'), refusal('BAD_ARCHIVE'), `listing: ${what}`);
    await assert.rejects(stage(t, file, 'static'), refusal('BAD_ARCHIVE'), what);
  }
});

// `stageContent` alone: the extraction's own refusals, with no listing in front of it.
const extractOnly = async (t, file) => {
  const staging = await tmp(t, 'ca-stage-');
  await stageContent({ path: file, type: 'tar', strip: 0, name: 'a.tgz' }, 'static', staging);
  return path.join(staging, 'content');
};

test('extraction alone creates no symlink or hardlink, and refuses a damaged archive', async (t) => {
  const outside = await tmp(t);
  const links = await rawTarball(t, [
    { name: 'index.html', data: 'x' }, { name: 'ln', type: '2', linkname: outside }, { name: 'hl', type: '1', linkname: 'index.html' },
  ]);
  assert.deepEqual(await listTree(await extractOnly(t, links)), ['index.html']);
  for (const [what, file] of Object.entries(await damaged(t))) {
    await assert.rejects(extractOnly(t, file), refusal('BAD_ARCHIVE'), what);
  }
});

test('a tarball past the file or byte cap is TOO_LARGE', async (t) => {
  const file = await rawTarball(t, [{ name: 'index.html', data: 'x' }, { name: 'a.txt', data: 'yy' }, { name: 'b.txt', data: 'zz' }]);
  await assert.rejects(stage(t, file, 'static', { maxBytes: 1e9, maxFiles: 2, maxMarkdownBytes: 1e6 }), refusal('TOO_LARGE'));
  await assert.rejects(stage(t, file, 'static', { maxBytes: 4, maxFiles: 100, maxMarkdownBytes: 1e6 }), refusal('TOO_LARGE'));
});

test('a tarball past the byte cap is refused without reading the rest of it, and is closed', { skip: process.platform !== 'linux' }, async (t) => {
  // 32 MiB that compresses about 100:1, under tar's ratio limit, with the second half of the file cut off:
  // a listing that reached the cut would answer BAD_ARCHIVE.
  const data = Buffer.alloc(32 * 1024 * 1024, crypto.randomBytes(4096));
  const file = await rawTarball(t, [{ name: 'big.bin', data }]);
  const size = Math.floor((await fsp.stat(file)).size / 2);
  await fsp.truncate(file, size);
  await assert.rejects(inspectSource(file, 'static'), refusal('BAD_ARCHIVE'), 'the cut is detected when the listing gets there');

  const handle = await fsp.open(file);
  const proto = Object.getPrototypeOf(handle);
  await handle.close();
  const read = t.mock.method(proto, 'read');
  await assert.rejects(inspectSource(file, 'static', { maxBytes: 1024, maxFiles: 100 }), refusal('TOO_LARGE'));
  const asked = read.mock.calls.reduce((sum, c) => sum + c.arguments[2], 0);
  assert.ok(asked > 0 && asked < size, `asked for ${asked} of ${size} bytes`);
  assert.deepEqual(await openUnder(path.dirname(file)), []);
});

test('an unreadable tarball fails with the filesystem error, not BAD_ARCHIVE', { skip: process.getuid?.() === 0 }, async (t) => {
  const file = await twoFiles(t);
  await fsp.chmod(file, 0o000);
  await assert.rejects(inspectSource(file, 'static'), { code: 'EACCES' });
});

test('a packed download is gzip and records no owner', async (t) => {
  const { staging } = await stage(t, await fixtureDir(t, { 'a.txt': 'x' }, 'pkg'));
  const bytes = await fsp.readFile(path.join(staging, 'content/pkg.tar.gz'));
  assert.deepEqual([...bytes.subarray(0, 2)], [0x1f, 0x8b]);
  await assertNoOwner(bytes);
});

const stagingLeftovers = (app) => fsp.readdir(path.join(app.storeDir, '.staging'));

test('a refused or failed ingest leaves no artifact and nothing staged', async (t) => {
  const app = await startApp(t, { limits: { maxBytes: 4096, maxFiles: 100, maxMarkdownBytes: 100 } });
  const cases = {
    UNSAFE_ENTRY: await rawTarball(t, [{ name: 'index.html', data: 'x' }, { name: 'ln', type: '2', linkname: '/' }]),
    BAD_ARCHIVE: (await damaged(t))['cut tar'],
    TOO_LARGE: await rawTarball(t, [{ name: 'index.html', data: 'x'.repeat(5000) }]),
  };
  // Lists cleanly and then fails part-way through the extraction: a file where a non-empty directory is.
  const clash = await rawTarball(t, [{ name: 'index.html', data: 'x' }, { name: 'd/f', data: 'y' }, { name: 'd', data: 'z' }]);
  for (const [code, file] of [...Object.entries(cases), ['BAD_ARCHIVE', clash]]) {
    const { data } = await app.mcp('publish_artifact', { path: file, title: 'x', kind: 'static' });
    assert.equal(data.code, code, `${file}: ${data.error}`);
  }
  assert.deepEqual(await stagingLeftovers(app), []);
  assert.deepEqual((await app.get('/api/artifacts')).data.artifacts, []);
});

test('a directory download that cannot be packed leaves nothing staged', { skip: process.getuid?.() === 0 }, async (t) => {
  const app = await startApp(t);
  const dir = await fixtureDir(t, { 'a.txt': 'x', 'locked.txt': 'y' });
  await fsp.chmod(path.join(dir, 'locked.txt'), 0o000);
  t.mock.method(console, 'error', () => {});
  const { data } = await app.mcp('publish_artifact', { path: dir, title: 'x' });
  assert.equal(data.code, 'INTERNAL');
  assert.deepEqual(await stagingLeftovers(app), []);
});

test('a directory that vanishes before it is packed fails the publish and leaves nothing staged', async (t) => {
  const app = await startApp(t);
  const dir = await fixtureDir(t, { 'a.txt': 'x' });
  const mkdir = fsp.mkdir;
  // Ingest makes content/ after it has walked the source and before it packs it.
  t.mock.method(fsp, 'mkdir', async (target, options) => {
    if (path.basename(String(target)) === 'content') await fsp.rm(dir, { recursive: true });
    return mkdir(target, options);
  });
  t.mock.method(console, 'error', () => {});
  const { data } = await app.mcp('publish_artifact', { path: dir, title: 'x' });
  assert.equal(data.code, 'INTERNAL');
  assert.deepEqual(await stagingLeftovers(app), []);
  assert.deepEqual((await app.get('/api/artifacts')).data.artifacts, []);
});
