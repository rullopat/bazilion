---
id: BAZ-126
title: "Files given to a page: an upload without you"
status: in_progress
created: 2026-12-07
release: v0.84.0
---

# BAZ-126 — Files given to a page: an upload without you

## Outcome

Asked on 2026-12-07: "another thing I forgot to add to this release, is the possibility to
automatically upload a file in the browser. At the moment, when an upload is needed, there is
the need always for my manual intervention. Is it possible to do it? does it needs a browser
extension update?" The browser tools had no way to give a page a file: an Agent could press the
button, and the file dialog was the owner's to answer. It is possible, and the extension needs
no update.

## As built

- **`browser_upload {ref, files}`** (`runtime/tools/browser.ts`, `upload` in
  `lib/browser/pool.ts`). `ref` is the file field, or what opens the file dialog: a file field
  is set, anything else is pressed and the dialog it opens is answered (Playwright's
  `filechooser`), so it never shows. `files` are of the Agent's workspace or uploads, read as
  its file tools read them, in Docker mode by their container paths.
- **Copies, not paths.** A browser given a path reads the file when the page sends it, so an
  Agent in a sandbox could put a link to a file of the host in its place meanwhile. The worker
  copies each file from the descriptor the contained-file checks opened (`copyContainedFile`)
  into a folder of `browsers/uploads/` in the home, under its own name; the daemon takes only
  files of such a folder, keeps the folder while the page that was given them is open, and
  empties `browsers/uploads/` when it starts.
- **Both browsers.** The Agent's own browser is handed the copies by path, at any size. The
  owner's Chrome cannot be handed a path by an extension, so Playwright sends it the bytes:
  through the extension as it is (`chrome.debugger` passes the commands on), under
  Playwright's 50 MB for one call, from which on the Agent is told in its own words. Which of the
  two a browser takes is said where it is connected (`AgentBrowser.takesFilesByPath`).
- **Told to Agents:** in the tool's description (do not press such a button, do not ask the
  owner to pick the file) and in `browser_click`'s, which are before them in every turn; the
  browser guide, kept short, only adds "upload" to what a page cannot make them do.

## Checks

- Real browsers (`browser-live`, `browser-extension`, `browser-attach` tests): a file field and
  a dialog behind a button, two files of one name, what the server received; in the Agent's
  own browser a link swapped in after the upload is not what is sent, and the copies go with
  their tab and with the browser; through the extension 8 MB arrive and 51 MB are refused.
- Without a browser: the tool's copies and what it leaves behind, the copy from host and
  Docker paths, refusals for links, other paths and folders.

## Limits

- An area that takes files only when they are dragged onto it is not served.
- `browser_click` on such a button still opens the dialog (on the owner's screen in their
  Chrome): only `browser_upload` answers it.
- A copy takes its room on the disk while its page is open.
