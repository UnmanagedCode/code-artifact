# Visual-verification harness

Drives the real UI and the server-rendered pages against a seeded sandbox store, using the shared `code-playwright` utilities, and saves a screenshot per step.

A shell outside code-conductor must first export the absolute projects root:

```bash
export CC_PROJECTS_ROOT=/path/to/projects-root
```

`show.mjs` also needs a code-conductor checkout, whose plugin bridge it serves (it only reads it):

```bash
export CC_CHECKOUT=/path/to/code-conductor
```

## Run

```bash
npm install                        # builds frontend/dist
node harness/playwright/golden.mjs
node harness/playwright/show.mjs     # show_artifact's chat page
```

Screenshots land in `harness/playwright/out/` (gitignored) as `<step>-<desktop|phone>-<light|dark>.png`.

## Files

| File | Role |
|---|---|
| `resolve.mjs` | Resolves the shared harness from `$CC_PROJECTS_ROOT` and cc's plugin bridge from `$CC_CHECKOUT` |
| `seed.mjs` | `bootServer` on a sandboxed `CONDUCTOR_PLUGIN_DATA_DIR` (with `PROJECTS_ROOT` emptied so no legacy store migrates); publishes a markdown artifact (two versions, the first backdated), a long, long-titled `liveNotes` markdown artifact (30 `## Section <i>` blocks), a static site, a download, a PNG and a hostile SVG (inferred as downloads) and two apps (one that runs, one that fails) over MCP, two artifacts for the update notice (`bump(key)` publishes a new version of one and returns its number), plus two downloads whose session labels are raw markdown and an unbroken URL, and a download with an unbroken title in a long unbroken project (`wideProject`, `ids.wide`), created through the store |
| `golden.mjs` | List (groups ordered by their newest artifact; every group collapsed on load; expand by click, Enter and Space; a row opens its artifact and the open groups survive Back and a reload via `sessionStorage`; the ⓘ Details link and Back; the filter field capped at `MAX_QUERY` (`maxLength`); the filter with a match and the header counting only matching rows, a collapse that a changed query re-opens, no match, **Clear filter** restoring the pre-search groups and focusing the field, Escape, and a hostile `<b>` query that stays text; at 320 and 375 px the long project and title truncate with no overflow and the header's count and time inside the viewport, and a long unbroken no-match query does not widen the page), detail, app detail, confirm dialog, prune dialog, cc ⋮ menu arrival (`?ccProject` and `?project=` on load opening their group; a simulated `navigate` that retargets without a reload or new history entry; an unknown and a hostile name; a missing name's alert; the filter through detail and Back; **Show all**; row links that match where their click goes; Back clearing the alert) and the markdown, download, static and app pages (stopped, Start, running frame, failed with log), plus the PNG and SVG download pages (the preview decodes, the SVG's script never marks the page, no overflow) and a top-level open of the SVG's `dl/` URL (a download, not a render), plus `ccArtifact.report()` from the static site (`NO_BRIDGE` standalone, then delivered to the publisher through a fake `ccBridge`) and from the running app (the raw `postMessage` protocol and the helper at its stable URL), the markdown sticky bar (one row; the long title truncated on phone while the badge stays whole; pinned at the top when scrolled; `scrollIntoView` clearing the header with and without the notice; Back from a scrolled page; the content shifting down one `--top-row-h` when the notice appears), the one-row bar on the download page, the update notice on a latest markdown view and a latest static view (empty and hidden while current; after `bump`, a visibilitychange shows **View update** naming the new version; a second `bump` replaces the text; the click switches and clears it; a pinned view of the current version stays empty, then after `bump` shows `Newer version v<m> available.` with a **View latest** link, no reload button, and the link opens the latest URL), ← Artifacts on every artifact page and its round trip (click, filtered list, Back), in light and dark at desktop and phone width; asserts the key states, that no list or detail page overflows horizontally, and fails on a console error, a failed request (the two host URLs excepted) or any request off the server's origin |
| `show.mjs` | `show_artifact` against a stand-in for cc: a host page framing `widget/show` through a proxy that mounts a sandboxed backend, cc's real `/pluginBridge.js` from `$CC_CHECKOUT` a second port as the CDN and a third as cc's REST (`tests/_fakeExec.mjs` runs its `/api/exec`), with one local and one remote project. A complete document (script order, standards mode, its own `<html>` attributes, cross-origin stylesheet), a fragment, an in-page link and `history.replaceState`, theme following and a page's own scheme, the same call posted twice, a page with no `height` that the frame follows (load, a late block and image, a `<details>` opened and closed, a sent reply, a narrower viewport; whole document and fragment), a backend replaced by one on an empty store, a library that never answers, no sideways overflow of a fragment at 360 px, and the reply example from `docs/features.md`: a refused send shows its code, a double-click sends once, form state survives a reply, and the answered state is known synchronously after a reload; and a page with `dir`: images, a subfolder, a stylesheet's `url()`, classic and module scripts and `fetch` load from the folder; in-page links, history, a reply and the followed height still work; a changed and a deleted file after a reload, and a new backend; a link from another site and from another port is 403; with `Sec-Fetch-Site` stripped, files load and a framed HTML file has an opaque origin. Screenshots `show-ask-*`, and `show-*` in light and dark at desktop and phone width |

## Notes

- Dark mode comes from `page.emulateMedia`: standalone, `theme-init.js` follows the OS.
- Standalone, `/pluginBridge.js` and `/pluginTheme.css` answer 404 by design; the harness ignores exactly those.
- cc's `navigate` is simulated (`history.replaceState` plus a synthetic `popstate`). cc's `ccBridge` is faked in the wrappers (`addInitScript`), so a real delivery to a live session is not covered. Not covered here either: behaviour inside a running cc (deep links, the bridge's history handling, a real ⋮ menu click). That needs a cc with the plugin enabled.
