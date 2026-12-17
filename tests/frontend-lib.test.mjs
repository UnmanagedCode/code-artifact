// Pins the pure UI logic: grouping/ordering, route parsing and writing, the project filter, cc menu arrival, which Open link is used, the displayed texts,
// and the overview's collapse state (its reducer and what is persisted) and filter search.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INITIAL_OVERVIEW, MAX_QUERY, MAX_SESSION_LABEL, appActions, filterArtifacts, filterByProject, formatBytes, groupByProject, isGroupOpen, isTransient, menuArrival, openHref,
  overviewReducer, parseOverviewState, parseRoute, plainLabel, relativeTime, routeSearch, serializeOverviewState, sessionText, statusLabel,
} from '../frontend/src/lib/artifacts.ts';

const art = (id, project, publishedAt) => ({
  id, project, title: id, kind: 'markdown', createdAt: publishedAt, link: `http://cc.internal/#plugin/code-artifact/a/${id}/`,
  versions: [{ n: 1, title: id, publishedAt, sessionId: null, sessionLabel: null, source: { name: 'x', type: 'file' }, bytes: 1, files: 1, versionLink: `http://cc.internal/#plugin/code-artifact/a/${id}/v/1/` }],
});

test('groupByProject orders projects by their newest artifact, not by name or input order', () => {
  const groups = groupByProject([
    art('a-old', 'alpha', '2026-01-15T00:00:00Z'), art('c1', 'charlie', '2026-01-01T00:00:00Z'),
    art('b1', 'bravo', '2026-03-01T00:00:00Z'), art('a-new', 'alpha', '2026-02-01T00:00:00Z'),
  ]);
  assert.deepEqual(groups.map((g) => g.project), ['bravo', 'alpha', 'charlie']);
  assert.deepEqual(groups[1].artifacts.map((a) => a.id), ['a-new', 'a-old']);
});

test('groupByProject ranks a project by its artifact\'s latest version, not its first', () => {
  const y = art('y', 'yankee', '2026-05-01T00:00:00Z');
  const z = art('z', 'zulu', '2026-01-01T00:00:00Z');
  z.versions.push({ ...z.versions[0], n: 2, publishedAt: '2026-06-01T00:00:00Z' });
  assert.deepEqual(groupByProject([y, z]).map((g) => g.project), ['zulu', 'yankee']);
});

test('groupByProject breaks a recency tie by project name', () => {
  const alpha = art('a', 'alpha', '2026-01-01T00:00:00Z');
  const beta = art('b', 'beta', '2026-01-01T00:00:00Z');
  assert.deepEqual(groupByProject([beta, alpha]).map((g) => g.project), ['alpha', 'beta']);
  assert.deepEqual(groupByProject([alpha, beta]).map((g) => g.project), ['alpha', 'beta']);
});

test('groupByProject orders by the latest version, not the first', () => {
  const a = art('a', 'p', '2026-01-01T00:00:00Z');
  a.versions.push({ ...a.versions[0], n: 2, publishedAt: '2026-05-01T00:00:00Z' });
  const b = art('b', 'p', '2026-03-01T00:00:00Z');
  assert.deepEqual(groupByProject([b, a])[0].artifacts.map((x) => x.id), ['a', 'b']);
});

test('groupByProject of nothing is empty', () => assert.deepEqual(groupByProject([]), []));

test('parseRoute reads the artifact from the query string', () => {
  assert.deepEqual(parseRoute(''), { view: 'list', project: null });
  assert.deepEqual(parseRoute('?'), { view: 'list', project: null });
  assert.deepEqual(parseRoute('?artifact=notes-abc123'), { view: 'detail', id: 'notes-abc123', project: null });
  assert.deepEqual(parseRoute('?ccProject=x&artifact=a-b'), { view: 'detail', id: 'a-b', project: null });
  assert.deepEqual(parseRoute('?artifact='), { view: 'list', project: null });
});

test('parseRoute reads the project filter', () => {
  assert.deepEqual(parseRoute('?project=demo'), { view: 'list', project: 'demo' });
  assert.deepEqual(parseRoute('?project=demo&artifact=a'), { view: 'detail', id: 'a', project: 'demo' });
  assert.deepEqual(parseRoute('?project='), { view: 'list', project: null });
});

test('routeSearch round-trips through parseRoute', () => {
  const routes = [
    { view: 'list', project: null },
    { view: 'list', project: 'demo' },
    { view: 'detail', id: 'a-b', project: null },
    { view: 'detail', id: 'a-b', project: 'demo' },
    { view: 'list', project: 'x&artifact=y' },
    { view: 'list', project: 'a b#c%d' },
    { view: 'detail', id: 'a-b', project: 'x&artifact=y' },
  ];
  for (const r of routes) assert.deepEqual(parseRoute(routeSearch(r)), r, JSON.stringify(r));
  assert.equal(routeSearch({ view: 'list', project: null }), '?');
});

const LIST = { view: 'list', project: null };
const DETAIL = { view: 'detail', id: 'a-b', project: 'tools' };

test('menu: a query with neither cc param is not an arrival', () => {
  for (const q of ['', '?', '?artifact=a', '?project=p']) assert.equal(menuArrival(q, LIST), null, q);
});

test('menu: ?ccProject shows that project\'s list and replaces the query with ?project=', () => {
  for (const current of [LIST, DETAIL]) {
    const a = menuArrival('?ccProject=demo', current);
    assert.deepEqual(a.route, { view: 'list', project: 'demo' });
    assert.equal(a.notice, null);
    assert.equal(a.search, '?project=demo');
  }
});

test('menu: ?ccWorktree is ignored at project scope', () => {
  assert.deepEqual(menuArrival('?ccProject=demo&ccWorktree=wt', DETAIL), menuArrival('?ccProject=demo', DETAIL));
});

test('menu: a missing or empty ccProject leaves the route as it was and reports a notice', () => {
  for (const current of [LIST, DETAIL]) {
    for (const q of ['?ccWorktree=wt', '?ccProject=', '?ccProject=&ccWorktree=wt']) {
      const a = menuArrival(q, current);
      assert.deepEqual(a.route, current, q);
      assert.equal(typeof a.notice, 'string', q);
      assert.ok(a.notice.length > 0, q);
      assert.equal(a.search, routeSearch(current), q);
    }
  }
});

test('menu: the replacement query never carries a cc param', () => {
  const queries = ['?ccProject=demo', '?ccProject=demo&ccWorktree=wt', '?ccWorktree=wt', '?ccProject=', '?ccProject=&ccWorktree=wt', '?ccProject=x%26ccProject%3Dy'];
  for (const current of [LIST, DETAIL]) {
    for (const q of queries) {
      const params = new URLSearchParams(menuArrival(q, current).search);
      assert.ok(!params.has('ccProject') && !params.has('ccWorktree'), q);
    }
  }
});

test('filterByProject keeps exact matches only', () => {
  const all = [art('a', 'demo', '2026-01-01T00:00:00Z'), art('b', 'Demo', '2026-01-01T00:00:00Z'), art('c', 'demo2', '2026-01-01T00:00:00Z')];
  assert.deepEqual(filterByProject(all, null), all);
  assert.deepEqual(filterByProject(all, 'demo').map((x) => x.id), ['a']);
  assert.deepEqual(filterByProject(all, 'nope'), []);
});

test('openHref picks the cc.internal link when embedded and a relative link otherwise', () => {
  const a = art('doc-abc123', 'p', '2026-01-01T00:00:00Z');
  const v = a.versions[0];
  assert.equal(openHref(true, a), a.link);
  assert.equal(openHref(true, a, v), v.versionLink);
  assert.equal(openHref(false, a), 'a/doc-abc123/');
  assert.equal(openHref(false, a, v), 'a/doc-abc123/v/1/');
});

test('formatBytes uses binary units', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1023), '1023 B');
  assert.equal(formatBytes(1024), '1.0 KiB');
  assert.equal(formatBytes(1536), '1.5 KiB');
  assert.equal(formatBytes(10 * 1024 * 1024), '10 MiB');
  assert.equal(formatBytes(5 * 1024 ** 3), '5.0 GiB');
});

test('sessionText prefers the label, then the 8-character id, then "unknown session"', () => {
  assert.equal(sessionText({ sessionId: 'abcdef123456', sessionLabel: 'Fix bug' }), 'Fix bug');
  assert.equal(sessionText({ sessionId: 'abcdef123456', sessionLabel: null }), 'abcdef12');
  assert.equal(sessionText({ sessionId: null, sessionLabel: null }), 'unknown session');
});

test('plainLabel strips emphasis and inline code markers', () => {
  assert.equal(plainLabel('**Operational task:** fix the `foo` parser'), 'Operational task: fix the foo parser');
  assert.equal(plainLabel('**Operational task: fix __it__ ~~now~~ and *soon*'), 'Operational task: fix it now and soon');
});

test('plainLabel renders a link or image as its text, including a link cut before its ")"', () => {
  assert.equal(plainLabel('see [the docs](https://example.com/x) now'), 'see the docs now');
  assert.equal(plainLabel('![diagram](a.png) shown'), 'diagram shown');
  assert.equal(plainLabel('read [the docs](https://exam'), 'read the docs');
});

test('plainLabel drops a leading heading, blockquote or list marker', () => {
  assert.equal(plainLabel('## Plan'), 'Plan');
  assert.equal(plainLabel('> note'), 'note');
  assert.equal(plainLabel('- item'), 'item');
  assert.equal(plainLabel('1. step'), 'step');
});

test('plainLabel collapses whitespace runs to one space and trims the ends', () => {
  assert.equal(plainLabel('  a \n\t b   c  '), 'a b c');
});

test('plainLabel shortens past MAX_SESSION_LABEL at a word boundary with an ellipsis, and leaves a label of exactly that length alone', () => {
  const long = Array.from({ length: 30 }, () => 'word').join(' ');
  const out = plainLabel(long);
  assert.ok(out.endsWith('…'));
  assert.ok(Array.from(out).length <= MAX_SESSION_LABEL + 1);
  assert.ok(long.startsWith(out.slice(0, -1)) && long[out.length - 1] === ' ');
  const exact = 'x'.repeat(MAX_SESSION_LABEL);
  assert.equal(plainLabel(exact), exact);
  assert.equal(Array.from(plainLabel('😀'.repeat(MAX_SESSION_LABEL + 5))).length, MAX_SESSION_LABEL + 1);
});

test('plainLabel backs up to the last space only when it falls past halfway, judged in code points', () => {
  assert.equal(plainLabel('short ' + 'x'.repeat(80)), 'short ' + 'x'.repeat(MAX_SESSION_LABEL - 6) + '…');
  const emoji = '😀'.repeat(20) + ' ' + 'y'.repeat(45);
  assert.equal(plainLabel(emoji), '😀'.repeat(20) + ' ' + 'y'.repeat(MAX_SESSION_LABEL - 21) + '…');
});

test('plainLabel strips a single "_" at the start of a word', () => {
  assert.equal(plainLabel('_emphasis_ here'), 'emphasis here');
  assert.equal(plainLabel('_start of label'), 'start of label');
  assert.equal(plainLabel('see (_this) now'), 'see (this) now');
});

test('plainLabel strips a single "_" at the end of a word: before a space, before punctuation and at the end', () => {
  assert.equal(plainLabel('finish_ now'), 'finish now');
  assert.equal(plainLabel('what_, yes'), 'what, yes');
  assert.equal(plainLabel('(see this_) now'), '(see this) now');
  assert.equal(plainLabel('end with_'), 'end with');
});

test('plainLabel backs up to the last space in the kept prefix, not the first', () => {
  const tail = 'y'.repeat(40);
  assert.equal(plainLabel(`ab ${'x'.repeat(40)} ${tail}`), `ab ${'x'.repeat(40)}…`);
  assert.equal(plainLabel(`${'x'.repeat(35)} ${'y'.repeat(14)} ${'z'.repeat(30)}`), `${'x'.repeat(35)} ${'y'.repeat(14)}…`);
});

test('sessionText falls back to the 8-character id when the label is only markup', () => {
  assert.equal(sessionText({ sessionId: 'abcdef123456', sessionLabel: '**' }), 'abcdef12');
  assert.equal(sessionText({ sessionId: 'abcdef123456', sessionLabel: '**Task:** `x`' }), 'Task: x');
});

test('plainLabel leaves an ordinary title byte-identical', () => {
  for (const t of ['Fix the login bug', 'snake_case_name cleanup', 'C# port', '#42 regression', 'a*b refactor', 'v1.2 - release notes', '[WIP] Fix the parser', 'array[0] handling']) {
    assert.equal(plainLabel(t), t);
  }
});

test('relativeTime counts in the largest whole unit', () => {
  const now = Date.parse('2026-06-01T12:00:00Z');
  const ago = (s) => relativeTime(new Date(now - s * 1000).toISOString(), now);
  assert.equal(ago(5), 'just now');
  assert.equal(ago(60), '1 minute ago');
  assert.equal(ago(150), '2 minutes ago');
  assert.equal(ago(3600), '1 hour ago');
  assert.equal(ago(86400 * 3), '3 days ago');
  assert.equal(ago(86400 * 60), '2 months ago');
});

test('appActions enables Start from stopped or failed and Stop while installing, starting or running', () => {
  assert.deepEqual(appActions('stopped'), { start: true, stop: false });
  assert.deepEqual(appActions('failed'), { start: true, stop: false });
  for (const s of ['installing', 'starting', 'running']) assert.deepEqual(appActions(s), { start: false, stop: true }, s);
});

test('isTransient is true only for the states that change by themselves', () => {
  assert.deepEqual(['stopped', 'installing', 'starting', 'running', 'failed'].filter(isTransient), ['installing', 'starting']);
});

test('statusLabel names every state', () => {
  for (const s of ['stopped', 'installing', 'starting', 'running', 'failed']) assert.ok(statusLabel(s).length > 0, s);
});

const reduce = (s, ...actions) => actions.reduce(overviewReducer, s);
const toggle = (project) => ({ type: 'toggle', project });
const query = (q) => ({ type: 'query', query: q });
const arrive = (project) => ({ type: 'arrive', project });

test('overview: the initial state has every group collapsed and no query', () => {
  for (const p of ['demo', 'tools', '']) assert.equal(isGroupOpen(INITIAL_OVERVIEW, p), false, p);
  assert.equal(INITIAL_OVERVIEW.query, '');
  assert.deepEqual(parseOverviewState(null), INITIAL_OVERVIEW);
});

test('overview: toggle opens a group, a second toggle closes it, other groups untouched', () => {
  const once = reduce(INITIAL_OVERVIEW, toggle('demo'), toggle('tools'));
  assert.equal(isGroupOpen(once, 'demo'), true);
  assert.equal(isGroupOpen(once, 'tools'), true);
  const twice = reduce(once, toggle('demo'));
  assert.equal(isGroupOpen(twice, 'demo'), false);
  assert.equal(isGroupOpen(twice, 'tools'), true);
});

test('overview: a query opens every group; toggling during a search collapses only that group and leaves the open set unchanged', () => {
  const before = reduce(INITIAL_OVERVIEW, toggle('tools'));
  const searching = reduce(before, query('rel'));
  for (const p of ['demo', 'tools', 'other']) assert.equal(isGroupOpen(searching, p), true, p);
  const collapsed = reduce(searching, toggle('demo'));
  assert.equal(isGroupOpen(collapsed, 'demo'), false);
  assert.equal(isGroupOpen(collapsed, 'tools'), true);
  assert.deepEqual(collapsed.open, before.open);
  assert.equal(isGroupOpen(reduce(collapsed, toggle('demo')), 'demo'), true, 'a second toggle re-opens it');
});

test('overview: a changed query re-opens groups collapsed during the last one; a whitespace-only change does not', () => {
  const collapsed = reduce(INITIAL_OVERVIEW, query('rel'), toggle('demo'));
  assert.equal(isGroupOpen(reduce(collapsed, query('rel ')), 'demo'), false);
  assert.equal(reduce(collapsed, query('rel ')).query, 'rel ', 'the input value is kept raw');
  assert.equal(isGroupOpen(reduce(collapsed, query('rele')), 'demo'), true);
});

test('overview: clearing the query restores the groups open before the search', () => {
  const before = reduce(INITIAL_OVERVIEW, toggle('tools'));
  const after = reduce(before, query('x'), toggle('tools'), toggle('demo'), query(''));
  assert.equal(isGroupOpen(after, 'tools'), true);
  assert.equal(isGroupOpen(after, 'demo'), false);
  assert.equal(isGroupOpen(reduce(before, query('x'), query('   ')), 'demo'), false, 'a whitespace-only query is not a search');
});

test('overview: arrive opens the named group and returns the same state when it is already open', () => {
  const arrived = reduce(INITIAL_OVERVIEW, arrive('demo'));
  assert.equal(isGroupOpen(arrived, 'demo'), true);
  assert.equal(isGroupOpen(arrived, 'tools'), false);
  assert.equal(overviewReducer(arrived, arrive('demo')), arrived);
});

test('overview: serialize then parse keeps open groups and the query and drops in-search collapses', () => {
  const s = reduce(INITIAL_OVERVIEW, toggle('demo'), query('rel'), toggle('tools'));
  assert.deepEqual(s.searchClosed, ['tools']);
  assert.deepEqual(JSON.parse(serializeOverviewState(s)), { open: ['demo'], query: 'rel' }, 'only the open groups and the query are written');
  assert.deepEqual(parseOverviewState(serializeOverviewState(s)), { open: ['demo'], query: 'rel', searchClosed: [] });
});

test('overview: parseOverviewState rejects malformed input', () => {
  for (const raw of ['{', '[]', 'null', '"x"', '{"open":"x","query":""}', '{"open":[1],"query":""}', '{"open":[]}', '{"open":[],"query":3}']) {
    assert.equal(parseOverviewState(raw), null, raw);
  }
});

const labelled = (id, project, label, extra = {}) => {
  const a = { ...art(id, project, '2026-01-01T00:00:00Z'), ...extra };
  a.versions = [{ ...a.versions[0], sessionLabel: label }];
  return a;
};

test('filterArtifacts: an empty or whitespace-only query returns the list unchanged', () => {
  const list = [art('a', 'p', '2026-01-01T00:00:00Z')];
  for (const q of ['', '   ', '\t\n']) assert.equal(filterArtifacts(list, q), list, JSON.stringify(q));
});

test('filterArtifacts matches title, kind, project, id and the shown session text, ignoring case', () => {
  const byTitle = { ...art('t-1', 'p', '2026-01-01T00:00:00Z'), title: 'Release Notes' };
  const byKind = { ...art('k-1', 'p', '2026-01-01T00:00:00Z'), kind: 'download' };
  const byProject = art('p-1', 'Tooling', '2026-01-01T00:00:00Z');
  // Every other field of this one differs from its id, so only the id can match.
  const byId = { ...art('zq-77', 'p', '2026-01-01T00:00:00Z'), title: 'Plain', kind: 'markdown' };
  const bySession = labelled('s-1', 'p', 'Refactor the parser');
  const list = [byTitle, byKind, byProject, byId, bySession];
  assert.deepEqual(filterArtifacts(list, 'rELEASE').map((a) => a.id), ['t-1']);
  assert.deepEqual(filterArtifacts(list, 'DownLoad').map((a) => a.id), ['k-1']);
  assert.deepEqual(filterArtifacts(list, 'tOOLING').map((a) => a.id), ['p-1']);
  assert.deepEqual(filterArtifacts(list, 'ZQ-7').map((a) => a.id), ['zq-77']);
  assert.deepEqual(filterArtifacts(list, 'PARSER').map((a) => a.id), ['s-1']);
});

test('filterArtifacts requires every term, each in any field', () => {
  const list = [{ ...art('a', 'release', '2026-01-01T00:00:00Z'), title: 'Demo page' }, { ...art('b', 'other', '2026-01-01T00:00:00Z'), title: 'Demo two' }];
  assert.deepEqual(filterArtifacts(list, 'demo release').map((a) => a.id), ['a']);
  assert.deepEqual(filterArtifacts(list, '  release   demo ').map((a) => a.id), ['a']);
  assert.deepEqual(filterArtifacts(list, 'demo nope'), []);
});

test('filterArtifacts matches the session as displayed, not its raw markdown', () => {
  const list = [labelled('a', 'p', '**Fix** the bug')];
  assert.equal(filterArtifacts(list, 'fix the').length, 1);
  assert.equal(filterArtifacts(list, '**').length, 0);
});

test('filterArtifacts treats regex and HTML characters literally', () => {
  const list = [{ ...art('a', 'p', '2026-01-01T00:00:00Z'), title: 'axb' }, { ...art('b', 'p', '2026-01-01T00:00:00Z'), title: 'see <b>here</b>' }];
  assert.deepEqual(filterArtifacts(list, 'a.b'), []);
  assert.deepEqual(filterArtifacts(list, '('), []);
  assert.deepEqual(filterArtifacts(list, '<b>').map((a) => a.id), ['b']);
});

test('filterArtifacts with no match is empty, and so are its groups', () => {
  const matched = filterArtifacts([art('a', 'p', '2026-01-01T00:00:00Z')], 'zzzz');
  assert.deepEqual(matched, []);
  assert.deepEqual(groupByProject(matched), []);
});

test('overview: parseOverviewState cuts a stored query to MAX_QUERY and keeps the open groups', () => {
  const long = 'q'.repeat(MAX_QUERY * 3);
  assert.deepEqual(parseOverviewState(JSON.stringify({ open: ['demo'], query: long })), { open: ['demo'], query: 'q'.repeat(MAX_QUERY), searchClosed: [] });
  const exact = 'q'.repeat(MAX_QUERY);
  assert.equal(parseOverviewState(JSON.stringify({ open: [], query: exact })).query, exact, 'a query of exactly MAX_QUERY is kept whole');
});
