# Features

What a user and an agent see. Interface contracts are in [protocol.md](protocol.md); internals in [architecture.md](architecture.md).

## Publishing

An agent publishes a local file, directory or `.tar.gz` with the `publish_artifact` MCP tool and gets a deep link. Artifacts are immutable and versioned: `update_artifact` adds a version, earlier versions stay.

Every tool that works on published artifacts answers in both formats cc asks for (`show_artifact` is text only). JSON is the complete data, shaped by the tool's `outputSchema` in the manifest. Text is prose for agents; there `list_artifacts` shows each artifact's latest version and points at `get_artifact` for all of them. A refusal carries its code in both.

### Kind inference

| Source | Kind | Notes |
|---|---|---|
| `*.md` file (any case) | `markdown` | Rendered once at publish time to sanitized HTML |
| `*.html` / `*.htm` file | `static` | Stored as the site's `index.html` |
| Directory with a root `index.html` | `static` | Served as a site |
| `*.tar.gz` / `*.tgz` with a root `index.html` | `static` | Extracted; a sole top-level directory is stripped (`tar czf x.tgz dist`) |
| Directory or tarball with a root `artifact.json` | `app` | Extracted like a site; the manifest is validated (`APP_MANIFEST_INVALID`). A root `artifact.json` wins over `index.html`; pass `kind:"static"` to publish such a directory as a site |
| Any other directory | `download` | Packed as `<name>.tar.gz` |
| Any other file or tarball | `download` | Kept as-is; a tarball is not extracted |

An explicit `kind` overrides inference when the source fits it, else `KIND_SOURCE_MISMATCH`. A tarball is listed (and refused if unsafe) only when no explicit kind is given or the kind is `static` or `app`; `kind:"download"` keeps any tarball untouched.

### Apps

A dynamic app is a directory or `.tar.gz` with a root `artifact.json`. code-artifact owns its process: **Start, Stop and logs come from the UI only** (no MCP tools). An app is published **stopped**; the user starts it from the link. Publish the source without `node_modules`: the install runs at first Start.

`artifact.json` (unknown keys are refused, which catches typos like `instal`):

| Key | Meaning |
|---|---|
| `start` | Required. The command that starts the app, run with `/bin/sh -c` from the working copy. It must listen on `$PORT` on loopback |
| `install` | Optional. Run once per version before the first start, in the same working copy |
| `prefix` | `"strip"` (default) or `"keep"`: what path the app is asked for, below |

Environment of `install` and `start`: the backend's environment plus `BASE_PATH` (`/plugins/code-artifact/app/<id>`, no trailing slash), `DATA_DIR` (`artifacts/<id>/data/` in the store; created on Start, survives updates, removed with the artifact) and, for `start` only, `PORT` (a free loopback port).

**Which path the app sees.** The app is served same-origin under `app/<id>/` through the plugin's reverse proxy, so it works inside cc and behind a code-hub share of cc. `BASE_PATH` (`/plugins/code-artifact/app/<id>`) is only the URL path when cc mounts the plugin; in a standalone `npm start` run the proxy is at `/app/<id>/…`, so any link or setting built from `BASE_PATH` (a `strip` app's prefixed links included) does not resolve there.
- `strip` forwards `/x` for `app/<id>/x`. Right for hand-written servers: use relative links, or prefix root-absolute ones with `$BASE_PATH`.
- `keep` forwards `$BASE_PATH/x`. Needed by frameworks that mount under their base themselves (Vite dev, Next `basePath`, SvelteKit, Astro); Vite's HMR WebSocket is accepted only under its `base`.

**Host and Origin.** The proxy sets `Host` to the app's own address (`127.0.0.1:<port>`; Vite 6 rejects unknown hosts), while the browser's `Origin` is cc's or the share's. A framework that compares `Origin` with `Host` for CSRF (Django, Rails) must be told to trust `X-Forwarded-Host`, which carries the original host.

Worked example, `strip`: `artifact.json` is `{"start": "node server.js"}` and `server.js` is

```js
require('node:http').createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  res.end(`<h1>Hello</h1><a href="${process.env.BASE_PATH}/about">about</a>`);
}).listen(process.env.PORT, '127.0.0.1');
```

Worked example, `keep` (a Vite scaffold published without `node_modules`):

```json
{
  "install": "npm ci",
  "start": "npx vite --host 127.0.0.1 --port $PORT --strictPort --base $BASE_PATH/",
  "prefix": "keep"
}
```

**Lifecycle.**
- **One process per artifact, always the latest version.** A pinned link to an older version shows "v<n> does not run; only the latest (v<m>) runs" and a link to the latest.
- **States:** `stopped`, `installing`, `starting`, `running`, `failed`. `starting` ends when the app accepts a connection on its port (or fails: it exits first, or does not listen within 60 s). A failed state shows the error and the log.
- **Install** runs asynchronously at the first Start of a version, in a fresh working copy of the published tree (`v/<n>/run/`), with a 15-minute limit. A failed install is retried from a clean copy; the published tree and its download never contain the install's output.
- **`update_artifact` restarts a running app** on the new version (a stopped app stays stopped). `DATA_DIR` persists.
- **Delete:** deleting the artifact stops the app and removes its data and logs. Deleting a version stops the app only when it is the version that runs, and the app then stays stopped. Prune never removes the running version.
- **A backend restart stops every app** (the plugin's stop, restart or update, or a crash): apps come back `stopped`, are never adopted, and a crash's orphans are reaped at the next boot.
- **Logs** (`app.log`, plus `app.log.1` from the previous run) hold the stdout and stderr of install and start and the host's own `[code-artifact]` lines; a running log over 1 MiB is rotated.

### Project and session

- `project` defaults to the calling session's project. The conductor's own project is not a user project, so a conductor must pass `project`.
- An explicit `project` must exist in cc (`PROJECT_UNKNOWN` otherwise).
- `sessionId` defaults to the calling session; the session's label is snapshotted at publish, so the UI can name the session after it exits. The snapshot is cc's display label: the session title if one is set at publish, else a preview of its first prompt. A title set later shows from the next `update_artifact`.

### Updating

`update_artifact` takes the artifact id and a new source of the **same kind** (`KIND_CHANGE` otherwise; pass `kind:"<stored>"` to force the source to be that kind). The project cannot change. A `title`, when given, becomes the current title.

### Deleting

`delete_artifact` removes a whole artifact, or one version when `version` is given. Version numbers are never reused. The only remaining version cannot be deleted on its own (`LAST_VERSION`).

## Showing without publishing

`show_artifact` shows an HTML page in the chat, at the call: a diagram, comparison, mockup or small chart that does not need to be kept. It takes `html` (a complete document or a fragment) and a `title` (the caption). Nothing is stored: no artifact, version, list entry or link. The chat holds the call, so the page shows again after a reload or a restart, and it works while the store is unconfigured. It publishes nothing, so it is safe in plan mode.

| `fit` | Box |
|---|---|
| `stretch` (default) | as wide as the chat; the layout must reflow |
| `scale` | laid out at `width`, shrunk as a whole to fit a narrower chat |
| `fixed` | always `width` wide, scrolling sideways in a narrower chat |

- **Width:** `scale` and `fixed` take `width`; its default is `WIDTH` in `src/show.js`.
- **Height:** without `height` the space follows the page's height, growing and shrinking. Give one for a page that fills its viewport or changes by itself; a given height stays fixed. Cases and limits: cc's `docs/plugins/widgets.md` ("Height"). The layout rules agents get are in the `html` parameter description (`conductor.plugin.json`).
- The HTML runs unsandboxed and without the plugin's CSP, with cc's API reach (the same trusted stance as a static site). Scripts run, and libraries and styles load from full `https` URLs.
- **Local files:** `dir`, an absolute folder, lets relative URLs in the page load that folder's files and subfolders (images, stylesheets, scripts, `fetch`), so they need not be inlined. Without `dir` nothing changes.
  - The folder is on the System the session's commands run on; a conductor's is on the cc host.
  - Files are read each time the page loads and never copied: a changed file shows as changed, a deleted one as missing.
  - Only files inside the folder are served; a symlink must stay inside it.
  - Refused at the call, and the page is not shown: a relative path, a missing folder, a path that is not a folder or cannot be read, a path too long to address.
- **Theme:** text, background, links and form controls follow cc's light or dark theme, live, until the page sets its own `color-scheme` or colours.
- **Older cc:** a cc that cannot show a page in the chat gets the refusal `WIDGETS_UNSUPPORTED`; the page is not shown, and the agent is told to publish it or say it in text. A cc whose bridge has no `followHeightOf` shows the page blank.
- **Conductor convention:** the plugin's `show-artifact` convention (on by default while the plugin is enabled) tells the conductor to use the tool only when text cannot show the thing or `AskUserQuestion` cannot ask it, and to publish large or lasting pages instead. Workers have the tool too.

### Getting an answer back

A shown page can send the user's answer to the agent (contract: [protocol.md](protocol.md#chat-replies)).

- `ccChat.reply(text)` sends `text` as the user's next message in the chat the page is shown in, with cc's **From a widget** badge.
- Draw the answered state from `ccChat.onReplies(fn)`: it survives a chat reload. A reply does not redraw the page.
- Disable the buttons while sending: each call sends a message.

```html
<p>Deploy to production?</p>
<div id="answer"></div>
<script>
const answer = document.getElementById('answer');
ccChat.onReplies((replies) => {
  if (replies.length) { answer.textContent = `Answered: ${replies.at(-1)}`; return; }
  answer.innerHTML = '<button>Yes</button> <button>No</button> <span role="status"></span>';
  const buttons = answer.querySelectorAll('button');
  for (const button of buttons) button.onclick = async () => {
    buttons.forEach((b) => { b.disabled = true; });
    const { ok, code } = await ccChat.reply(button.textContent);
    if (ok) return; // onReplies draws the answered state
    answer.querySelector('span').textContent = `Not sent: ${code}`;
    buttons.forEach((b) => { b.disabled = false; });
  };
});
</script>
```

Known limits:

- The page goes away with its call: a rewind, or cc pruning the call. The HTML stays in the agent's context.
- A link without `target="_blank"` replaces the page inside the frame, a `cc.internal` link included, and `location.reload()` or a `<form>` submitted without `preventDefault()` blanks it, until the chat is reloaded.
- Without `dir`, relative URLs resolve under the plugin and find nothing. `ccArtifact.report()` is not available: use `ccChat.reply()`; it goes to this chat, not to a publishing session.
- Rewinding past a reply removes it from `onReplies`.
- `prefers-color-scheme` follows the OS, not cc. A page that sets only a text or only a background colour can be unreadable in one theme.
- A page taller than its given `height`, or than cc's maximum when none is given, scrolls inside itself.
- A conductor that is already running gets the tool and the convention at its next spawn or resume.
- Rendering is verified in Chromium only.

Limits of `dir`:

- A file on a remote System over `REMOTE_FILE_MAX` (`src/folders.js`) does not load.
- A remote file answers no `Range` request, so a video from it cannot seek.
- A remote read the browser has abandoned still runs to its end and keeps its `REMOTE_READS` slot (`src/folders.js`).
- `/x.png` and `../x.png` do not reach the folder.
- A very long folder path is refused.
- When cc is opened over plain HTTP from another machine, an HTML file from the folder shown in a frame is isolated from the page.

## Viewing

Deep links look like `http://cc.internal/#plugin/code-artifact/a/<id>/` (latest) and `…/a/<id>/v/<n>/` (pinned). cc opens them in-app.

| Kind | What the link shows |
|---|---|
| `markdown` | A compact header bar (**← Artifacts**, title, `v<n>` latest or pinned, Download) that stays at the top while the document scrolls, over the rendered document |
| `static` | A compact header bar (**← Artifacts**, title, `v<n>` latest or pinned, Download) over an iframe that fills the rest of the view and shows the site as authored, same-origin, with its own scripts and styles. A deeper deep link (`…/a/<id>/docs/page.html`) opens that page in the frame |
| `download` | A compact header bar (**← Artifacts**, title, `v<n>`) that stays at the top, over a landing page with the file name, size, publish time and a Download button; an image (the extensions `PREVIEW_IMAGE` in `src/pages.js` matches on the stored file name) previews inline above the name, as an `<img>`, so an SVG's scripts never run |
| `app` | A bar (**← Artifacts**, title, `v<n>` latest or pinned, live status, Start/Stop, Logs, Download) over an iframe with the running app. While the app is not running, a panel with a large **Start**, the error if any and a live log tail replaces the iframe. Navigation inside the frame is not mirrored to cc's URL |

On markdown and download pages the bar is one row: a long title is cut with `…`; the badge and buttons always show whole.

Every artifact view starts with **← Artifacts**: the overview list filtered to the artifact's project (`?project=<name>`); **Show all** drops the filter. It is a normal navigation, so browser Back returns to the artifact.

### Updates while viewing

A latest view (`a/<id>/`, any kind) checks for a new version every `POLL_MS` (`assets/update-check.js`) while the page is visible, and at once when the tab becomes visible again. It never switches by itself; the notice is a strip under the bar; on markdown and download pages it stays at the top with the bar while the page scrolls.

| What the check finds | Notice | Then |
|---|---|---|
| A newer latest version | `Updated to v<m>.` with **View update** | Keeps checking; further updates replace the text with the newest `v<m>`, one notice and one button |
| The shown version was deleted | `v<n> was deleted.` with **View v<m>** | Keeps checking |
| The artifact was deleted | `This artifact was deleted.`, no button | Stops checking |
| The plugin unreachable or any other failure | Unchanged | Retries on the next check |

- **View update** reloads the page, which shows whatever is latest at that moment.
- On a scrolled markdown or download page, the notice appearing shifts the content down one row, once; scroll anchoring does not hold the position (checked in Chromium by the harness).
- A pinned view (`a/<id>/v/<n>/`, every kind) runs the same check but never switches by itself, and its control is a link to the latest URL of the same sub-path rather than a reload:

  | What the check finds | Notice | Then |
  |---|---|---|
  | A newer latest version | `Newer version v<m> available.` with **View latest** | Keeps checking |
  | The pinned version was deleted | `v<n> was deleted.` with **View v<m>** (the same link) | Keeps checking |
  | The artifact was deleted | `This artifact was deleted.`, no link | Stops checking |

  An app's pinned page of a version that no longer runs keeps its "does not run" panel with **Open latest** and has no check.
- The UI's detail view is unchanged.
- An app that runs is already restarted on the new version by `update_artifact`, so the app inside the frame serves the new code whatever the notice says; **View update** refreshes the header, version badge, Download link and report target.
- On a static site, **View update** opens the page the URL names, not the page last reached by clicking inside the frame (the same limit as deep links).

### Reporting back to the publishing session

A static site or app page can send data back to the session that published the version you are viewing, with `ccArtifact.report(data)` (a static site has it automatically; an app loads `/plugins/code-artifact/_page/report.js`). The session receives the JSON in a prompt that labels it untrusted artifact data. The call resolves `{ok: true}` or `{ok: false, code}`.

- It works only while the artifact is open in cc's UI (a deep link, the dock, or **Open** in the list). Viewed outside cc it answers `NO_BRIDGE`.
- One attempt: nothing is stored or retried. A session that has ended, is unknown or is busy answers with cc's code.
- Each report is capped in size and rate per page load; codes and limits in [protocol.md](protocol.md#artifact-reports).

Every version can be downloaded from `dl/<id>/<n>`; a static or app version downloads as `<id>-v<n>.tar.gz` (an app's published tree).

## UI

The plugin's own page (nav label "Artifact"):

- **List**: artifacts grouped by project (projects by their newest artifact's latest version, newest first, ties by name; artifacts newest first). Each project is a header button (chevron, name, artifact count, newest publish time) that expands or collapses its rows; every group starts collapsed. Each artifact is one row: title, kind, the app status (apps), latest version, relative time and the publishing session (its label as plain text, else the 8-character id, else "unknown session"; the full text in a tooltip). Markdown in the label is stripped and a label longer than `MAX_SESSION_LABEL` (`frontend/src/lib/artifacts.ts`) is cut to at most that many code points, backing up to the last space only when it falls past halfway, with `…` appended. Title and session truncate to the row, so a long unbroken one never widens the page; on a phone the row's details wrap under the title, and the session drops to its own line when they don't fit. Clicking a row opens the artifact; its ⓘ **Details** button opens the detail view. An empty state names `publish_artifact`.
- **Filter**: a search field above the list narrows it as you type (at most `MAX_QUERY` characters, `frontend/src/lib/artifacts.ts`; a longer stored query is cut to that length). Matching ignores case; every space-separated term must appear in the artifact's title, kind, project, id or shown session text. Only groups with a match show, all expanded; collapsing one lasts until the query changes, and clearing the filter (Escape, or **Clear filter** on the no-match message) restores the groups open before. A count `<n> of <total> artifacts` is shown (and announced) while filtering.
- **Kept per tab**: which groups are open and the filter text are stored in the tab's `sessionStorage` (`OVERVIEW_STORAGE_KEY`, `frontend/src/lib/overviewStorage.ts`), so a reload or Back to the list keeps them and a new tab starts collapsed.
- **App rows and detail**: an app row shows a status badge. An app's detail view adds a panel with the status, **Start**, **Stop**, **Open**, the latest version's `start`, `install` and `prefix`, and the log tail (polled every second while installing or starting, else every 5 s).
- **Detail** (`?artifact=<id>`): versions newest first, each naming its session as the list does (`sessionText`), with **Open** (pinned), **Download** and **Delete** (a confirm dialog; disabled on the last version), plus **Delete artifact**.
- **Project filter** (`?project=<name>`): the list shows only that project, its group expanded, under a strip with the name as text and **Show all**. The filter carries through the detail (`?project=<name>&artifact=<id>`); its Back and **Delete artifact** return to the filtered list. With no artifacts in that project, the empty state names it. An artifact view's **← Artifacts** arrives at this filtered list.
- **Delete old…**: deletes versions published more than N days ago, optionally for one project. A live dry-run count is shown first. Every artifact keeps its latest version.
- Follows cc's light/dark theme and session width; works on a phone.

### Open from code-conductor

- **Show artifacts** sits in the ⋮ menu of each project row in cc's sidebar, under "Artifact". Worktree rows have none: an artifact belongs to a project, not a worktree.
- A click opens the list filtered to that project (see **Project filter**) and fetches the list afresh. An already-open page switches in place, without a reload.
- cc's query is replaced in place with `?project=<name>`, so a reload or Back never repeats the click.
- A name with no artifacts (cc lists only live projects) shows the project's empty state.
- A click that names no project shows an alert with **Dismiss** and leaves the view as it was. Any later navigation, Back included, clears the alert.
- A click only reads: it never creates, publishes or deletes anything.
