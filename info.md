Agents make things you need to look at: a plan, a report, a site, or a running tool. Each one gets a link in cc that outlives the session that made it.

![Example Artifact page: documents, apps and files by project](images/list.light.webp)

The Artifact page lists everything agents published, by project. Filter it, then open an artifact to see its versions and download an older one.

## Run an app from a link

An app is published stopped: press Start on its link to try a tool or prototype. The first Start runs the app's install command, if it has one. Stop ends it; Logs shows output and errors.

![Example shop app with Stop and Logs](images/app.light.webp)

## Read a plan on your phone

A markdown document opens as a formatted page with headings, lists and tables. It fits a phone, so you can read a plan anywhere.

![Example design document on a phone](images/document-phone.light.webp)

## What it adds to cc

- An Artifact page in the Apps menu, under Review & knowledge, and a Show artifacts item in each project's menu.
- Tools to publish, update, list, read and delete artifacts, and to show pages in the chat, for conductors and workers.
- A page an agent publishes can send your input back to that agent's session.
- A show-artifact convention for conductors: show a page in the chat only when text or a question cannot do the job; publish anything large or lasting.

## Good to know

- Needs Node.js 22.18 or later. Its page is built by `npm install`.
- **Run only what you trust.** An app is a program on cc's machine with the same access to your files as cc, and it receives your browser's cookies for cc. A static site or shown page can control cc as if it were you.
- cc has no sign-in, and neither does this plugin: anyone who can open cc can read, run and delete artifacts.
- Artifacts are files in the plugin's data folder under your projects folder. Deleting one removes its files, logs and app data.
- Apps stop when the plugin restarts, and only an app's latest version runs.
- Image files that a markdown document links to on disk are not published with it.
