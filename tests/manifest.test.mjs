// Pins the manifest: identity, flat tool schemas inside cc's validator subset, tool names equal the handler names, health path answers, menu items,
// show_artifact's limits and the conductor convention.
import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import { PLUGIN_ID } from '../src/links.js';
import { createTools } from '../src/mcp.js';
import { KINDS } from '../src/kinds.js';
import { FITS, HEIGHT, TITLE_MAX, WIDTH } from '../src/show.js';
import { startApp } from './_helpers.mjs';
import { checkSchema } from './_jsonSchemaSubset.mjs';

const manifest = JSON.parse(await fsp.readFile(new URL('../conductor.plugin.json', import.meta.url), 'utf8'));
const ALLOWED_PROP_KEYS = new Set(['type', 'enum', 'minLength', 'maxLength', 'pattern', 'minimum', 'maximum', 'description', 'default']);

test('the manifest identifies the plugin for pluginApi 1', () => {
  assert.equal(manifest.id, PLUGIN_ID);
  assert.equal(manifest.pluginApi, 1);
  assert.match(manifest.id, /^[a-z][a-z0-9-]*$/);
});

test('every tool schema is flat and uses only the validator subset', () => {
  for (const tool of manifest.mcp.tools) {
    const schema = tool.inputSchema;
    assert.equal(schema.type, 'object', tool.name);
    for (const banned of ['$ref', 'oneOf', 'anyOf', 'allOf', 'not']) assert.ok(!JSON.stringify(schema).includes(`"${banned}"`), `${tool.name} uses ${banned}`);
    for (const [prop, def] of Object.entries(schema.properties ?? {})) {
      assert.ok(!('properties' in def), `${tool.name}.${prop} nests properties`);
      for (const key of Object.keys(def)) assert.ok(ALLOWED_PROP_KEYS.has(key), `${tool.name}.${prop} uses ${key}`);
      assert.ok(['string', 'integer'].includes(def.type), `${tool.name}.${prop}`);
    }
    for (const req of schema.required ?? []) assert.ok(req in schema.properties, `${tool.name} requires unknown ${req}`);
  }
});

test('kind enums equal the supported kinds', () => {
  for (const tool of manifest.mcp.tools) {
    const kind = tool.inputSchema.properties.kind;
    if (kind) assert.deepEqual(kind.enum, KINDS, tool.name);
  }
});

const byName = (name) => manifest.mcp.tools.find((t) => t.name === name);

test('every tool except show_artifact declares an outputSchema inside cc\'s subset with an object root', () => {
  assert.ok(!('outputSchema' in byName('show_artifact')), 'cc offers widgets on text calls only');
  for (const tool of manifest.mcp.tools.filter((t) => t.name !== 'show_artifact')) {
    assert.ok(tool.outputSchema, `${tool.name} has no outputSchema`);
    checkSchema(tool.outputSchema);
    assert.equal(tool.outputSchema.type, 'object', tool.name);
  }
});

test('the inlined schema copies cannot drift: list items equal get, publish equals update', () => {
  assert.deepEqual(byName('list_artifacts').outputSchema.properties.artifacts.items, byName('get_artifact').outputSchema);
  assert.deepEqual(byName('publish_artifact').outputSchema, byName('update_artifact').outputSchema);
});

test('every kind enum in an outputSchema equals the supported kinds', () => {
  const found = [];
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== 'object') return;
    if (node.properties?.kind?.enum) found.push(node.properties.kind.enum);
    Object.values(node).forEach(walk);
  };
  manifest.mcp.tools.forEach((t) => walk(t.outputSchema));
  assert.ok(found.length >= 3);
  for (const e of found) assert.deepEqual(e, KINDS);
});

test('tool descriptions are format-neutral: they promise no output shape', () => {
  for (const tool of manifest.mcp.tools) {
    assert.doesNotMatch(tool.description, /\bJSON\b|\breturns? (text|prose)\b|\bstructured(Content)?\b/, tool.name);
  }
});

test('the manifest tool names equal the handler names', () => {
  assert.deepEqual(manifest.mcp.tools.map((t) => t.name).sort(), Object.keys(createTools({})).sort());
});

test('the declared healthPath and mcp endpoint exist on the server', async (t) => {
  const app = await startApp(t);
  assert.equal((await app.get(manifest.backend.healthPath)).status, 200);
  const res = await app.raw('POST', manifest.mcp.endpoint, { tool: 'list_artifacts', arguments: {}, caller: {}, format: 'json' });
  assert.equal(res.status, 200);
  assert.ok(manifest.mcp.timeoutMs <= 120000);
});

test('the tool set carries no process lifecycle: Start, Stop and logs are the UI\'s', () => {
  assert.deepEqual(
    manifest.mcp.tools.map((t) => t.name).sort(),
    ['delete_artifact', 'get_artifact', 'list_artifacts', 'publish_artifact', 'show_artifact', 'update_artifact'],
  );
});

test('the kind descriptions do not call app unsupported, and publish explains the artifact.json source', () => {
  const text = JSON.stringify(manifest);
  assert.doesNotMatch(text, /not supported yet/);
  const publish = manifest.mcp.tools.find((t) => t.name === 'publish_artifact');
  assert.match(publish.description, /artifact\.json/);
});

test('menuItems open the UI root at project scope only', () => {
  assert.ok(Array.isArray(manifest.menuItems) && manifest.menuItems.length > 0);
  for (const item of manifest.menuItems) {
    assert.deepEqual(Object.keys(item).sort(), ['label', 'path', 'scope']);
    assert.ok(item.label.trim().length > 0);
    assert.equal(item.scope, 'project', 'artifacts carry no worktree');
    assert.equal(item.path, manifest.frontend.path, 'only the UI document handles a menu arrival');
  }
});

test('show_artifact\'s limits, enum and defaults equal the ones the handler applies', () => {
  const { fit, width, height, title } = byName('show_artifact').inputSchema.properties;
  assert.deepEqual(fit.enum, FITS);
  assert.equal(fit.default, FITS[0]);
  assert.deepEqual({ min: width.minimum, max: width.maximum, default: width.default }, WIDTH);
  assert.deepEqual({ min: height.minimum, max: height.maximum, default: height.default }, HEIGHT);
  assert.equal(title.maxLength, TITLE_MAX);
});

test('the convention is for the conductor, its file exists, and every tool it names is in the manifest', async () => {
  assert.equal(manifest.conventions.length, 1);
  const [convention] = manifest.conventions;
  assert.equal(convention.scope, 'conductor');
  const text = await fsp.readFile(new URL(`../${convention.file}`, import.meta.url), 'utf8');
  const named = [...text.matchAll(/`(?:mcp__code-conductor__code-artifact__)?([a-z]+_artifacts?)`/g)].map((m) => m[1]);
  assert.ok(named.includes('show_artifact'));
  for (const name of named) assert.ok(byName(name), `${name} is not in the manifest`);
});
