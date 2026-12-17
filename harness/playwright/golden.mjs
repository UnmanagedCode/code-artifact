// Golden-path visual check: boots the backend on a seeded sandbox store, drives the list (collapsed groups, the filter, narrow phones), detail, prune dialog, cc ⋮ menu arrival and
// the markdown, download (CSV, PNG and hostile SVG) and static pages, and saves a screenshot per step in light and dark and at phone width.
// Run: node harness/playwright/golden.mjs   (needs `npm install` first, for frontend/dist; export CC_PROJECTS_ROOT outside cc)
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSER } from './resolve.mjs';
import { seed } from './seed.mjs';
import { MAX_QUERY, groupByProject } from '../../frontend/src/lib/artifacts.ts';

const { withPage } = await import(BROWSER);
const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out');
mkdirSync(outDir, { recursive: true });
const HOST_URLS = /pluginBridge\.js|pluginTheme\.css/;

const world = await seed();
const failures = [];
const shots = [];

function watchErrors(page) {
  page.on('console', (m) => {
    if (m.type() === 'error' && !HOST_URLS.test(m.text()) && !/^Failed to load resource/.test(m.text())) failures.push(m.text());
  });
  page.on('response', (r) => { if (r.status() >= 400 && !HOST_URLS.test(r.url()) && !(r.status() === 409 && /\/stop$/.test(r.url()))) failures.push(`${r.status()} ${r.url()}`); });
  page.on('pageerror', (e) => failures.push(`pageerror: ${e.message}`));
  page.on('request', (r) => { if (!r.url().startsWith(world.url) && !r.url().startsWith('data:')) failures.push(`external request: ${r.url()}`); });
}

const VIEWS = [
  { name: 'desktop', viewport: { width: 1100, height: 800 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
];
const SCHEMES = ['light', 'dark'];

const post = (url) => fetch(`${world.url}/${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
const stopApps = () => Promise.all([world.ids.app, world.ids.failing].map((id) => post(`api/apps/${id}/stop`)));
async function waitFailed(id) {
  for (let i = 0; i < 100; i++) {
    if ((await (await fetch(`${world.url}/api/apps/${id}`)).json()).status === 'failed') return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${id} never failed`);
}

try {
  for (const { name: vname, viewport } of VIEWS) {
    for (const scheme of SCHEMES) {
      await withPage(async (page) => {
        watchErrors(page);
        await page.emulateMedia({ colorScheme: scheme });
        const shot = async (step) => {
          const file = path.join(outDir, `${step}-${vname}-${scheme}.png`);
          await page.screenshot({ path: file, animations: 'disabled', fullPage: step.startsWith('page-') && !step.startsWith('page-static') && !step.endsWith('-scrolled') });
          shots.push(file);
        };

        // List, grouped by project, every group collapsed.
        const sections = () => page.locator('main section[aria-label]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
        const byRecency = async () => groupByProject((await (await fetch(`${world.url}/api/artifacts`)).json()).artifacts).map((g) => g.project);
        const header = (p) => page.locator(`main section[aria-label="${p}"] > h2 > button`);
        const expanded = async (p) => (await header(p).getAttribute('aria-expanded')) === 'true';
        const expand = async (p) => { if (!(await expanded(p))) await header(p).click(); };
        const details = (title) => page.getByRole('link', { name: `Details: ${title}`, exact: true });
        const row = (title) => page.locator('main li > a').filter({ hasText: title });
        const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
        const all = (await (await fetch(`${world.url}/api/artifacts`)).json()).artifacts;
        const WIDE = world.wideProject;

        await page.goto(world.url);
        await page.getByRole('heading', { name: 'Code Artifact', level: 1 }).waitFor();
        await header('demo').waitFor();
        assert.deepEqual(await sections(), await byRecency());
        assert.equal((await sections()).at(-1), 'tools', 'groups by recency, not name: tools holds only the oldest-published artifact');
        assert.equal(await page.locator('main section[aria-label] > h2 > button[aria-expanded="false"]').count(), 3, 'every group starts collapsed');
        assert.equal(await page.locator('main li:visible').count(), 0, 'no row shows while collapsed');
        await shot('list');
        assert.ok(await fits(), `collapsed list overflows at ${vname} width`);

        // Expand by click and by keyboard: Enter and Space toggle the focused header.
        await header('demo').click();
        assert.ok(await expanded('demo'));
        await header('tools').focus();
        await page.keyboard.press('Enter');
        assert.ok(await expanded('tools'), 'Enter expands');
        await page.keyboard.press(' ');
        assert.ok(!(await expanded('tools')), 'Space collapses');
        await page.keyboard.press('Enter');
        assert.ok(await expanded('tools'), 'Enter re-expands');
        assert.ok(!(await expanded(WIDE)), 'other groups untouched');
        await details('Release notes').waitFor();
        assert.equal(await page.getByRole('link', { name: /^Details: / }).count(), all.filter((a) => a.project !== WIDE).length, 'one row per artifact in the open groups');
        assert.equal(await page.getByText('Stopped', { exact: true }).count(), 2, 'both app rows show a status badge');
        const plain = 'Operational task: fix the foo parser, see the spec and ship…';
        await page.getByText(plain, { exact: true }).first().waitFor();
        await shot('list-expanded');
        assert.ok(await fits(), `list overflows at ${vname} width`);

        // A row opens its artifact; the open groups survive Back and a reload (sessionStorage).
        assert.equal(await row('Release notes').getAttribute('href'), `a/${world.ids.markdown}/`);
        await row('Release notes').click();
        await page.waitForURL(`${world.url}/a/${world.ids.markdown}/`);
        await page.goBack();
        await header('demo').waitFor();
        assert.ok(await expanded('demo') && await expanded('tools'), 'groups stay open after Back from an artifact');
        await page.reload();
        await header('demo').waitFor();
        assert.ok(await expanded('demo') && await expanded('tools'), 'groups stay open after a reload');

        // The ⓘ link opens the detail view; Back returns to the list as it was.
        await details('Release notes').click();
        await page.getByRole('heading', { name: 'Release notes', level: 1 }).waitFor();
        assert.match(new URL(page.url()).search, /artifact=release-notes-/);
        await page.goBack();
        await header('demo').waitFor();
        assert.ok(await expanded('demo') && await expanded('tools') && !(await expanded(WIDE)), 'Back from the detail keeps the groups');

        // Filter: matching groups only, all open; a collapse lasts until the query changes; no match; clear; Escape; a hostile query stays text.
        const filter = page.getByRole('searchbox', { name: 'Filter artifacts' });
        const status = page.locator('main p[role="status"]');
        assert.equal(await filter.evaluate((el) => el.maxLength), MAX_QUERY, 'the field caps the query at MAX_QUERY');
        await filter.fill('releas');
        await status.filter({ hasText: `1 of ${all.length} artifacts` }).waitFor();
        assert.deepEqual(await sections(), ['demo']);
        assert.ok(await expanded('demo'));
        assert.equal((await header('demo').locator('[data-slot="badge"]').textContent()).trim(), '1 artifact', 'the header counts the matching rows');
        await details('Release notes').waitFor();
        await shot('list-filter');
        await header('demo').click();
        assert.ok(!(await expanded('demo')), 'a group collapses during a search');
        await filter.fill('release');
        assert.ok(await expanded('demo'), 'a changed query re-opens it');
        await filter.fill('zzzz');
        await page.getByText('No artifacts match “zzzz”.').waitFor();
        await status.filter({ hasText: `0 of ${all.length} artifacts` }).waitFor();
        await shot('list-filter-empty');
        assert.ok(await fits(), `no-match list overflows at ${vname} width`);
        await page.getByRole('button', { name: 'Clear filter' }).click();
        assert.equal(await filter.inputValue(), '');
        assert.ok(await filter.evaluate((el) => el === document.activeElement), 'Clear filter focuses the field');
        assert.equal((await status.textContent()).trim(), '');
        assert.deepEqual(await sections(), await byRecency());
        assert.ok(await expanded('demo') && await expanded('tools') && !(await expanded(WIDE)), 'clearing restores the groups open before the search');
        await filter.fill('demo');
        await filter.press('Escape');
        assert.equal(await filter.inputValue(), '', 'Escape clears the query');
        await filter.fill('<b>x</b>');
        await page.getByText('No artifacts match “<b>x</b>”.').waitFor();
        assert.equal(await page.locator('main b').count(), 0);
        await filter.press('Escape');
        assert.equal(await filter.inputValue(), '');

        // Narrow phones: the long, unbroken project and title truncate; the header's count and time stay inside the viewport.
        if (vname === 'phone') {
          await expand(WIDE);
          for (const width of [320, 375]) {
            await page.setViewportSize({ width, height: 700 });
            assert.ok(await fits(), `list overflows at ${width} px`);
            for (const part of [header(WIDE).locator('[data-slot="badge"]'), header(WIDE).locator('> span').last()]) {
              const box = await part.boundingBox();
              assert.ok(box.x >= 0 && box.x + box.width <= width + 0.5, `${WIDE} header part inside the viewport at ${width} px`);
            }
            await header(WIDE).scrollIntoViewIfNeeded();
            await shot(`list-${width}`);
            // A long unbroken query must not widen the column through its no-match message.
            const long = 'q'.repeat(40);
            await filter.fill(long);
            await page.getByText(`No artifacts match “${long}”.`).waitFor();
            assert.ok(await fits(), `a long no-match query overflows at ${width} px`);
            await shot(`list-filter-long-${width}`);
            await filter.press('Escape');
          }
          await page.setViewportSize(viewport);
          await header(WIDE).click();
        }

        // A markdown session label shows as plain text on the detail view too.
        await page.goto(`${world.url}/?artifact=${world.ids.labelled}`);
        await page.getByRole('heading', { name: 'Labelled session', level: 1 }).waitFor();
        await page.getByText(plain, { exact: true }).first().waitFor();
        await shot('detail-label');
        assert.ok(await fits(), `detail overflows at ${vname} width`);
        await page.goto(`${world.url}/?artifact=${world.ids.unbroken}`);
        await page.getByRole('heading', { name: 'Unbroken session', level: 1 }).waitFor();
        await shot('detail-unbroken');
        assert.ok(await fits(), `detail with an unbroken label overflows at ${vname} width`);

        // App detail: status, Start/Stop, the manifest and the (empty) log.
        await stopApps();
        await page.goto(`${world.url}/?artifact=${world.ids.app}`);
        await page.getByRole('heading', { name: 'Demo app', level: 1 }).waitFor();
        assert.ok(await page.getByRole('button', { name: 'Start' }).isEnabled());
        assert.ok(await page.getByRole('button', { name: 'Stop' }).isDisabled());
        await page.getByText('node server.js', { exact: true }).waitFor();
        await shot('detail-app');
        await page.getByRole('button', { name: 'Start' }).click();
        await page.getByText('Running', { exact: true }).first().waitFor();
        assert.ok(await page.getByRole('button', { name: 'Stop' }).isEnabled());
        await page.locator('pre[aria-label="App log"]').filter({ hasText: 'demo app listening' }).waitFor();
        await shot('detail-app-running');
        await stopApps();

        await page.goto(world.url);
        await expand('demo');

        // Detail of the two-version markdown artifact.
        await details('Release notes').click();
        await page.getByRole('heading', { name: 'Release notes', level: 1 }).waitFor();
        assert.equal(await page.locator('section[aria-label="Versions"] > *').count(), 2);
        assert.ok(await page.getByText('latest', { exact: true }).isVisible());
        assert.match(new URL(page.url()).search, /artifact=release-notes-/);
        await shot('detail');

        // Delete a version: the confirm dialog opens and cancels cleanly.
        await page.getByRole('button', { name: 'Delete', exact: true }).first().click();
        await page.getByRole('dialog').waitFor();
        await shot('confirm');
        await page.getByRole('button', { name: 'Cancel' }).click();
        await page.getByRole('dialog').waitFor({ state: 'hidden' });

        // A single-version artifact cannot lose its only version.
        await page.goBack().catch(() => {});
        await page.goto(`${world.url}/?artifact=${world.ids.download}`);
        await page.getByRole('heading', { name: 'Quarterly report', level: 1 }).waitFor();
        assert.ok(await page.getByRole('button', { name: 'Delete', exact: true }).isDisabled());

        // Prune dialog with its live dry-run count.
        await page.goto(world.url);
        await page.getByRole('button', { name: /Delete old/ }).click();
        await page.getByRole('dialog').waitFor();
        await page.getByTestId('prune-preview').filter({ hasText: /Deletes 1 version across 1 artifact/ }).waitFor();
        await shot('prune');
        await page.getByRole('button', { name: 'Cancel' }).click();
        await page.getByRole('dialog').waitFor({ state: 'hidden' });

        // cc ⋮ "Show artifacts": the project's list on load, with the cc query replaced in place.
        const search = () => page.evaluate(() => location.search);
        // What cc's navigate does on an already-open page: replaceState plus a synthetic popstate, never a load.
        const navigate = (q) => page.evaluate((q) => { history.replaceState(null, '', q); dispatchEvent(new PopStateEvent('popstate')); }, q);
        // A fresh tab's storage: the arrival alone must open the named group.
        await page.evaluate(() => sessionStorage.clear());
        await page.goto(`${world.url}/?ccProject=demo`);
        await details('Release notes').waitFor();
        assert.ok(await expanded('demo'), 'a ?ccProject= arrival opens its group');
        assert.equal(await search(), '?project=demo');
        assert.deepEqual(await sections(), ['demo']);
        assert.ok(await page.getByRole('button', { name: 'Show all' }).isVisible());
        await shot('menu-project');
        assert.ok(await fits(), `menu project list overflows at ${vname} width`);

        // Retarget in place: a fresh list fetch, no reload, no new history entry.
        await page.evaluate(() => { window.__marker = 1; });
        const historyLength = await page.evaluate(() => history.length);
        await Promise.all([page.waitForRequest((r) => /\/api\/artifacts$/.test(r.url())), navigate('?ccProject=tools')]);
        await details('Demo site').waitFor();
        assert.equal(await page.evaluate(() => window.__marker), 1, 'navigate must not reload the page');
        assert.deepEqual(await sections(), ['tools']);
        assert.equal(await search(), '?project=tools');
        assert.equal(await page.evaluate(() => history.length), historyLength);

        // An unknown name is an empty project; a hostile one stays text.
        await page.goto(`${world.url}/?ccProject=nope`);
        await page.getByText(/No artifacts in project “nope” yet/).waitFor();
        await shot('menu-empty');
        await page.goto(`${world.url}/?ccProject=%3Cb%3Ex%3C%2Fb%3E`);
        await page.getByText('No artifacts in project “<b>x</b>” yet', { exact: false }).waitFor();
        assert.equal(await page.locator('main b').count(), 0);

        // No project named: an alert, and the view stays as it was.
        await page.evaluate(() => sessionStorage.clear());
        await page.goto(`${world.url}/?project=demo`);
        await details('Release notes').waitFor();
        assert.ok(await expanded('demo'), 'a ?project= view opens its group');
        await navigate('?ccWorktree=wt');
        await page.getByRole('alert').filter({ hasText: /named no project/ }).waitFor();
        assert.deepEqual(await sections(), ['demo']);
        assert.equal(await search(), '?project=demo');
        await shot('menu-notice');
        assert.ok(await fits(), `menu notice overflows at ${vname} width`);

        // The filter carries through the detail and its Back; Show all drops it. A row's href matches where its click goes.
        const rowHref = async () => new URL(await details('Release notes').getAttribute('href'), world.url).searchParams;
        assert.equal((await rowHref()).get('project'), 'demo', 'a filtered row link keeps the filter');
        await details('Release notes').click();
        await page.getByRole('heading', { name: 'Release notes', level: 1 }).waitFor();
        assert.equal(new URL(page.url()).searchParams.get('project'), 'demo');
        await page.getByRole('button', { name: 'Artifacts' }).click();
        await page.getByRole('button', { name: 'Show all' }).waitFor();
        assert.equal(await search(), '?project=demo');
        assert.deepEqual(await sections(), ['demo']);
        await page.getByRole('button', { name: 'Show all' }).click();
        await header('tools').waitFor();
        await expand('tools');
        await details('Demo site').waitFor();
        assert.deepEqual(await sections(), await byRecency());
        assert.equal(await search(), '', 'an empty query: location.search reads "" for a bare "?"');
        assert.ok(!(await rowHref()).has('project'), 'an unfiltered row link carries no project');

        // A plain Back after the notice clears it.
        await page.goto(`${world.url}/?project=demo`);
        await details('Release notes').click();
        await page.getByRole('heading', { name: 'Release notes', level: 1 }).waitFor();
        await navigate('?ccWorktree=wt');
        await page.getByRole('alert').filter({ hasText: /named no project/ }).waitFor();
        await page.goBack();
        await page.getByRole('button', { name: 'Show all' }).waitFor();
        assert.equal(await search(), '?project=demo');
        assert.equal(await page.getByRole('alert').count(), 0, 'Back clears the notice');

        // Every artifact page starts with ← Artifacts; it opens the list filtered to the artifact's project, and Back returns.
        const backRoundTrip = async (url, project, heading) => {
          await page.goto(url);
          await page.getByRole('link', { name: 'Artifacts' }).click();
          await page.getByRole('heading', { name: 'Code Artifact', level: 1 }).waitFor();
          await page.getByRole('button', { name: 'Show all' }).waitFor();
          assert.equal(await page.locator('main').getByText(`Project: ${project}`).count(), 1, `the list is filtered to ${project}`);
          await page.goBack();
          await heading.waitFor();
        };
        const artifactsLink = page.getByRole('link', { name: 'Artifacts' });

        // Server-rendered pages.
        await page.goto(`${world.url}/a/${world.ids.markdown}/`);
        await page.getByRole('heading', { name: 'Release notes', level: 1 }).first().waitFor();
        assert.ok(await page.locator('article.md table').isVisible());
        assert.equal(await page.locator('article.md input[type=checkbox]').count(), 2);
        await artifactsLink.waitFor();
        await shot('page-markdown');
        // Markdown and download pages: a compact bar of one row, pinned at the top while the document scrolls.
        // `--top-row-h` as the page resolves it, read through a probe so the check does not restate the stylesheet.
        const topRowH = () => page.evaluate(() => {
          const probe = document.createElement('div');
          probe.style.cssText = 'position:absolute;visibility:hidden;height:var(--top-row-h)';
          document.body.append(probe);
          const h = probe.getBoundingClientRect().height;
          probe.remove();
          return h;
        });
        async function assertOneRow() {
          const bar = page.getByRole('banner');
          const info = await bar.evaluate((el) => {
            const box = el.getBoundingClientRect();
            const items = [...el.children].map((c) => { const r = c.getBoundingClientRect(); return { tag: c.tagName, centre: r.y + r.height / 2, right: r.right, width: r.width }; });
            return { items, right: box.right, height: box.height };
          });
          const centres = info.items.map((i) => i.centre);
          assert.ok(Math.max(...centres) - Math.min(...centres) < 2, `the bar's children share one row (${centres})`);
          assert.ok(info.height <= (await topRowH()) + 0.5, 'the bar is no taller than one row');
          for (const i of info.items) assert.ok(i.right <= info.right + 0.5, `a ${i.tag} item sits fully inside the bar (right ${i.right} vs ${info.right})`);
        }
        await page.goto(`${world.url}/a/${world.ids.liveNotes}/`);
        await page.getByRole('heading', { name: 'Section 17' }).waitFor();
        await assertOneRow();
        assert.ok(await fits(), `long markdown overflows at ${vname} width`);
        // A narrow viewport where the fixed items plus the title's base basis (`.bar h1`) would not fit one row, so only the sticky bar's nowrap and shrinking title keep it on one row.
        if (vname === 'phone') {
          const wide = viewport;
          await page.setViewportSize({ width: 340, height: wide.height });
          const demand = await page.getByRole('banner').evaluate((el) => {
            const cs = getComputedStyle(el);
            const h1 = el.querySelector('h1');
            const basis = parseFloat(getComputedStyle(document.documentElement).fontSize) * 6;
            const fixed = [...el.children].filter((c) => c !== h1).reduce((sum, c) => sum + c.getBoundingClientRect().width, 0);
            return fixed + basis + parseFloat(cs.columnGap) * (el.children.length - 1) + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
          });
          assert.ok(demand > 340, `precondition: a wrapping bar would not fit one row at 340px (needs ${demand}px)`);
          await assertOneRow();
          assert.ok(await fits(), `long markdown overflows at 340px`);
          await page.setViewportSize(wide);
        }
        const titleH1 = page.getByRole('banner').getByRole('heading', { level: 1 });
        const truncated = await titleH1.evaluate((el) => el.scrollWidth > el.clientWidth);
        if (vname === 'phone') {
          assert.ok(truncated, 'the long title is truncated on the phone');
        }
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        const banner = page.getByRole('banner');
        assert.ok(Math.abs((await banner.boundingBox()).y) < 1, 'the bar stays at the top of the viewport when scrolled');
        assert.ok(await artifactsLink.isVisible(), '← Artifacts stays visible when scrolled');
        await shot('page-markdown-scrolled');
        const clearsHeader = async (label) => {
          await page.getByRole('heading', { name: 'Section 17' }).evaluate((el) => el.scrollIntoView());
          const headingTop = (await page.getByRole('heading', { name: 'Section 17' }).boundingBox()).y;
          const headerBottom = await page.evaluate(() => document.querySelector('.page-top').getBoundingClientRect().bottom);
          assert.ok(headingTop >= headerBottom - 0.5, `${label}: scrollIntoView lands below the header (${headingTop} vs ${headerBottom})`);
        };
        await clearsHeader('bar only');
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await artifactsLink.click();
        await page.getByRole('button', { name: 'Show all' }).waitFor();
        assert.equal(await page.locator('main').getByText('Project: demo').count(), 1, 'the list is filtered to demo');
        await page.goBack();
        await page.getByRole('heading', { name: 'Section 17' }).waitFor();
        await page.goto(`${world.url}/a/${world.ids.download}/`);
        await page.getByRole('link', { name: 'Download' }).waitFor();
        await artifactsLink.waitFor();
        await shot('page-download');
        await assertOneRow();
        assert.ok(await fits(), `page-download overflows at ${vname} width`);
        // Image downloads preview inline; the SVG's script never runs and its external image is never fetched.
        for (const [step, id] of [['page-download-png', world.ids.image], ['page-download-svg', world.ids.svg]]) {
          await page.goto(`${world.url}/a/${id}/`);
          const img = page.locator('.landing .preview img');
          await img.waitFor();
          await page.waitForFunction(() => document.querySelector('.landing .preview img').complete);
          assert.ok(await img.evaluate((el) => el.naturalWidth > 0), `${step}: the image decodes`);
          assert.ok(await page.getByRole('link', { name: 'Download' }).isVisible(), `${step}: Download is visible`);
          assert.equal(await page.evaluate(() => document.documentElement.dataset.pwned), undefined, `${step}: the SVG's script ran`);
          assert.ok(await fits(), `${step} overflows at ${vname} width`);
          await shot(step);
        }
        // Opened top-level, dl/ downloads the SVG instead of rendering it.
        const [svgDownload] = await Promise.all([page.waitForEvent('download'), page.goto(`${world.url}/dl/${world.ids.svg}/1`).catch(() => {})]);
        assert.equal(svgDownload.suggestedFilename(), 'evil.svg');
        assert.equal(await page.evaluate(() => document.documentElement.dataset.pwned), undefined, 'the SVG ran when opened top-level');
        await page.goto(`${world.url}/a/${world.ids.static}/`);
        // The wrapper: a compact bar plus an iframe that fills the rest of the viewport and shows the site.
        await page.frameLocator('iframe.site').getByRole('heading', { name: 'Demo site' }).waitFor();
        const frameBox = await page.locator('iframe.site').boundingBox();
        const barBox = await page.locator('.bar').boundingBox();
        assert.ok(Math.abs(frameBox.y - (barBox.y + barBox.height)) < 2, 'the iframe sits directly under the bar');
        assert.ok(Math.abs(frameBox.y + frameBox.height - viewport.height) < 2, 'the iframe fills the viewport');
        assert.ok(Math.abs(frameBox.width - viewport.width) < 2, 'the iframe spans the width');
        assert.match(await page.locator('iframe.site').getAttribute('src'), /^\.\.\/\.\.\/raw\//);
        await artifactsLink.waitFor();
        await shot('page-static');
        assert.ok(await fits(), `static page overflows at ${vname} width`);
        // ccArtifact.report(): standalone the wrapper has no ccBridge, so the page hears NO_BRIDGE.
        const frameAt = (re) => page.frames().find((f) => re.test(new URL(f.url()).pathname));
        const reportFrom = (frame, data) => frame.evaluate((d) => window.ccArtifact.report(d), data);
        assert.deepEqual(await reportFrom(frameAt(/^\/raw\//), { rating: 5 }), { ok: false, code: 'NO_BRIDGE' });
        // A fake ccBridge in the wrappers only (where cc's bridge defines it): the report reaches the publishing session, framed.
        await page.addInitScript(() => {
          if (!location.pathname.startsWith('/a/')) return;
          window.__reports = [];
          window.ccBridge = { sendPrompt: (sessionId, text) => { window.__reports.push({ sessionId, text }); return Promise.resolve({ ok: true }); } };
        });
        await page.reload();
        await page.frameLocator('iframe.site').getByRole('heading', { name: 'Demo site' }).waitFor();
        assert.deepEqual(await reportFrom(frameAt(/^\/raw\//), { rating: 5 }), { ok: true });
        const [sent] = await page.evaluate(() => window.__reports);
        assert.equal(sent.sessionId, 'a1b2c3d4-0000');
        assert.match(sent.text, /^\[Artifact report\] Your artifact "Demo site"/);
        assert.match(sent.text, /```json\n\{"rating":5\}\n```$/);
        await shot('page-static-reported');
        // App wrapper: stopped panel, Start, the running frame, then a failed app with its log tail.
        await stopApps();
        await page.goto(`${world.url}/a/${world.ids.app}/`);
        await page.locator('.app-panel [data-role="start"]').waitFor();
        assert.equal(await page.locator('iframe.site').count(), 0);
        await artifactsLink.waitFor();
        await shot('page-app-stopped');
        assert.ok(await fits(), `app page overflows at ${vname} width`);
        await page.locator('.app-panel [data-role="start"]').click();
        await page.frameLocator('iframe.site').getByRole('heading', { name: 'App says hi' }).waitFor();
        assert.equal(await page.locator('.badge.status').textContent(), 'running');
        assert.ok(Math.abs((await page.locator('iframe.site').boundingBox()).height + (await page.locator('.bar').boundingBox()).height - viewport.height) < 2, 'the frame fills the viewport');
        await shot('page-app-running');
        assert.ok(await fits(), `running app page overflows at ${vname} width`);
        // An app reports with the raw protocol, or by loading the helper from its stable URL.
        const appFrame = frameAt(/^\/app\//);
        const raw = await appFrame.evaluate(() => new Promise((resolve) => {
          addEventListener('message', (ev) => { if (ev.data && ev.data.ccArtifact === 1 && ev.data.id === 'g1') resolve(ev.data); });
          parent.postMessage({ ccArtifact: 1, type: 'report', id: 'g1', json: '{"app":true}' }, location.origin);
        }));
        assert.deepEqual(raw, { ccArtifact: 1, type: 'result', id: 'g1', ok: true });
        await appFrame.evaluate(() => new Promise((resolve, reject) => {
          const s = Object.assign(document.createElement('script'), { src: '/_page/report.js', onload: resolve, onerror: reject });
          document.head.appendChild(s);
        }));
        assert.deepEqual(await reportFrom(appFrame, { via: 'helper' }), { ok: true });
        assert.deepEqual((await page.evaluate(() => window.__reports)).map((r) => r.sessionId), ['a1b2c3d4-0000', 'a1b2c3d4-0000']);
        // A refused Stop while running shows in the bar and leaves the frame up.
        await page.route('**/api/apps/*/stop', (route) => route.fulfill({ status: 409, contentType: 'application/json', body: '{"error":"stop refused: demo","code":"X"}' }));
        await page.locator('[data-role="toggle"]').click();
        await page.locator('[data-role="action-error"]', { hasText: 'stop refused: demo' }).waitFor();
        assert.equal(await page.locator('iframe.site').count(), 1, 'the app is still framed');
        await shot('page-app-action-error');
        await page.unroute('**/api/apps/*/stop');
        await page.locator('[data-role="toggle"]').click();
        await page.locator('.app-panel').waitFor();
        await page.locator('.badge.status', { hasText: 'stopped' }).waitFor();
        await post(`api/apps/${world.ids.failing}/start`);
        await waitFailed(world.ids.failing);
        await page.goto(`${world.url}/a/${world.ids.failing}/`);
        await page.locator('.app-error', { hasText: /exited with code 4/ }).waitFor();
        await page.locator('pre.log', { hasText: 'boom: cannot bind' }).waitFor();
        await shot('page-app-failed');
        await post(`api/apps/${world.ids.failing}/stop`);
        await backRoundTrip(`${world.url}/a/${world.ids.markdown}/`, 'demo', page.getByRole('heading', { name: 'Release notes', level: 1 }).first());
        await backRoundTrip(`${world.url}/a/${world.ids.static}/`, 'tools', page.frameLocator('iframe.site').getByRole('heading', { name: 'Demo site' }));
        await backRoundTrip(`${world.url}/a/${world.ids.app}/`, 'demo', page.locator('.app-panel [data-role="start"]'));
        await page.goto(`${world.url}/a/${world.ids.static}/v/1/`);
        await page.frameLocator('iframe.site').getByRole('heading', { name: 'Demo site' }).waitFor();
        await shot('page-static-pinned');
        // Update notice: a latest view hears of a new version, names the newest, and switches only on click.
        for (const [key, step, ready] of [
          ['liveNotes', 'page-update-markdown', () => page.locator('article.md').waitFor()],
          ['liveSite', 'page-update-static', () => page.frameLocator('iframe.site').getByRole('heading', { name: 'Live site' }).waitFor()],
        ]) {
          const check = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
          await page.goto(`${world.url}/a/${world.ids[key]}/`);
          await ready();
          const status = page.getByRole('status');
          assert.equal(await status.count(), 1, `${step}: the empty region stays in the accessibility tree`);
          assert.equal((await status.textContent()).trim(), '', `${step}: no notice while current`);
          const box = await status.boundingBox();
          assert.ok(box.width <= 1 && box.height <= 1, `${step}: the empty region is visually hidden`);
          const style = await status.evaluate((el) => { const c = getComputedStyle(el); return [c.position, c.paddingTop, c.paddingBottom, c.borderTopWidth, c.borderBottomWidth]; });
          assert.deepEqual(style, ['absolute', '0px', '0px', '0px', '0px'], `${step}: the empty region takes no layout space`);
          const scrolled = key === 'liveNotes';
          const probe = page.getByRole('heading', { name: 'Section 20' });
          let probeY = 0;
          if (scrolled) {
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            probeY = (await probe.boundingBox()).y;
          }
          const first = await world.bump(key);
          await check();
          const viewUpdate = page.getByRole('button', { name: 'View update' });
          await viewUpdate.waitFor();
          if (scrolled) {
            const bar = await page.getByRole('banner').boundingBox();
            const button = await viewUpdate.boundingBox();
            assert.ok(button.y >= bar.y + bar.height - 1 && button.y + button.height <= viewport.height, 'View update sits in the viewport under the bar');
            { const dy = (await probe.boundingBox()).y - probeY; const row = await topRowH(); assert.ok(Math.abs(dy - row) <= 2, `the content shifts down one row when the notice appears (moved ${dy}px, row ${row}px)`); }
            await clearsHeader('bar and notice');
          }
          assert.match(await status.textContent(), new RegExp(`v${first}\\b`));
          await shot(step);
          assert.ok(await fits(), `${step} overflows at ${vname} width`);
          const second = await world.bump(key);
          await check();
          await status.getByText(`v${second}.`).waitFor();
          assert.equal(await page.getByRole('button', { name: 'View update' }).count(), 1, `${step}: one notice, one button`);
          await viewUpdate.click();
          await page.getByText(`v${second} · latest`).waitFor();
          assert.equal((await status.textContent()).trim(), '', `${step}: the notice is gone after the switch`);
          // A pinned view of the version just reached hears of the next one, and its link leads to the latest URL; it never switches itself.
          const pinStep = `${step}-pinned`;
          await page.goto(`${world.url}/a/${world.ids[key]}/v/${second}/`);
          await ready();
          assert.equal((await status.textContent()).trim(), '', `${pinStep}: no notice while the pinned version is latest`);
          const third = await world.bump(key);
          await check();
          const viewLatest = page.getByRole('link', { name: 'View latest' });
          await viewLatest.waitFor();
          assert.match(await status.textContent(), new RegExp(`Newer version v${third} available`));
          assert.equal(await page.getByRole('button', { name: 'View update' }).count(), 0, `${pinStep}: no reload button`);
          assert.equal(await viewLatest.count(), 1, `${pinStep}: one link`);
          await shot(pinStep);
          assert.ok(await fits(), `${pinStep} overflows at ${vname} width`);
          await viewLatest.click();
          await page.getByText(`v${third} · latest`).waitFor();
          assert.equal(new URL(page.url()).pathname, `/a/${world.ids[key]}/`, `${pinStep}: the link opens the latest URL`);
          assert.equal((await status.textContent()).trim(), '', `${pinStep}: no notice on the latest view`);
        }
      }, { headless: true, viewport });
    }
  }
  assert.deepEqual(failures, [], `console or network failures:\n${failures.join('\n')}`);
  console.log(`golden path ok: ${shots.length} screenshots in ${outDir}`);
  for (const s of shots) console.log(s);
} finally {
  await world.close();
}
