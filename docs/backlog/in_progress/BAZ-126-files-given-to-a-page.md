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
extension update?" An Agent could press the button, and the file dialog was the owner's to
answer. It is possible, and the extension needs no update. On 2026-12-08, of the first build's
limits (50 MB in the owner's Chrome, no drop, a plain click still opening the dialog): "quite
big, it means no video upload in many cases and drag and drop as well. can we overcome them?"

## As built

- **`browser_upload {ref, files, drop?}`** (`runtime/tools/browser.ts`, `upload` in
  `lib/browser/pool.ts`). A file field is set; anything else is pressed and the dialog it opens
  is answered (Playwright's `filechooser`), so it never shows; with `drop` the files are
  dropped on `ref`. `files` are of the Agent's workspace or uploads, read as its file tools
  read them, in Docker mode by their container paths.
- **Copies, not paths.** A browser given a path reads the file when the page sends it, so an
  Agent in a sandbox could put a link to a file of the host in its place meanwhile. The worker
  copies each file from the descriptor the contained-file checks opened (`copyContainedFile`)
  into `browsers/uploads/` in the home; the daemon takes only such copies, keeps them while
  it holds the page that was given them, and empties the folder when it starts.
- **Any size, in both browsers** (`AgentBrowser.takesFiles`). The Agent's own browser reads
  the copies by their path. So can the owner's Chrome, through the extension as it is:
  `chrome.debugger` passes `DOM.setFileInputFiles` and `Input.dispatchDragEvent` on, and Chrome
  allows a path to an extension that may read files, which an unpacked one may until the
  owner switches that off (the Agent is then told what to switch on). But a tab there stays
  open when Bazilion lets go of it, and the copies go then: so a page is sent the files whole
  while Playwright sends that much (under 50 MB), and only larger ones and drops go by path.
  A browser at a debugging address is sent them whole or not at all, and none is dropped.
- **A drop** (`dropFiles`) is Chrome's own drag events with the files' paths: trusted events,
  each file a file of the computer. The files are held over the middle of what shows of the
  element, a `dragover` at a time, until the page takes them (it cancels the event) or the
  time an action has is over; then they are taken out of the view, which the page hears.
- **A plain click or key** has the file dialog it opens caught while it is carried out
  (`catchingFileDialog`): not shown, and the Agent told to give the files itself.

## Checks

- Real Chrome (`browser-live`, `browser-extension`, `browser-attach` tests): a field, a dialog
  behind a button, what the server received; a link swapped in afterwards is not sent; drops
  on an area, a late one, a tall one, a frame, what takes none; a click's and a key's dialog
  caught. Through the extension small files go whole, a 60 MB one is picked and dropped, and
  with file access off the Agent is told so. Without a browser: the tool's copies, refusals.

## Limits

- In the owner's Chrome a large or dropped file not yet sent when Bazilion stops, updates or
  is cancelled on the debugging bar is gone for the page. A dialog a page opens later shows,
  and a copy takes its room on the disk while its page is open.
