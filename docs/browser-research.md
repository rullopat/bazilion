# Managed browser

Each Agent has a browser of its own: the Chrome, Brave, Edge or Chromium installed on the machine,
running on a persistent profile, so cookies and logins carry over from turn to turn. Agents use it
through the `browser_*` tools: they read pages as accessibility snapshots, click, type, fill forms,
give pages files, switch tabs and take screenshots. Every Agent has them while
`BAZILION_BROWSER_ENABLED` is on (the default). A conversation starts with the ones that open and
read a page; the first use of either brings the others for the rest of that conversation, so one
that never browses does not carry them all in every request.

Agents can work in the browser you already have open instead, with your logins: see
[Your running browser](#your-running-browser). The setting is the default, and you can tell an
Agent which one to use in a conversation: see
[Its own or yours, per conversation](#its-own-or-yours-per-conversation).

## Its own or yours, per conversation

**Which browser, unless you say otherwise** on the **Browser** card (`BAZILION_BROWSER`) is
where every conversation starts: the Agent's own browser unless you change it. In a conversation,
ask the Agent to "use my Chrome" or "use your own browser": it switches with `browser_use`, and its
browser tools work there for the rest of that conversation, in later turns too. Other conversations
keep the default.

- Moving to your Chrome asks you first, in the conversation and on Telegram, as a risky command
  does: on every site you are signed in to, the Agent acts as you, and a page it reads must not
  be able to talk it into that. **Allow** lasts for the conversation. In a turn nobody can answer
  (a schedule, a teammate's message), the move is refused and the Agent says so. With your Chrome
  as the default, nothing is asked.
- Going back to its own browser needs nothing. A move made without asking, while your Chrome was
  the default, ends when you change the default: the conversation goes back to the Agent's own
  browser.
- A helper starts in the browser of the conversation that started it; it cannot move to your
  Chrome itself, since nobody can approve that in a helper's turn.
- Your Chrome is reached when the Agent switches, so a Chrome without Bazilion's extension
  connected says so then.
- An Agent's own browser and its tabs in your Chrome stay open side by side: one conversation can
  work in your Chrome while another, or a helper, works in its own browser, and moving between
  them closes neither. **Browser** in the Agent's side panel names the one it used last.

## Which browser

Without `BAZILION_BROWSER_EXECUTABLE_PATH`, Bazilion uses the first browser it finds in the usual
install places: Chrome, then Brave, Edge and Chromium. On Linux those are paths such as
`/usr/bin/google-chrome`; on macOS the app bundles in `/Applications` and `~/Applications`.

When none is installed, the daemon downloads Chromium once (a few hundred MB on disk) into
Playwright's browser cache: `~/.cache/ms-playwright` on Linux, `~/Library/Caches/ms-playwright` on
macOS, or `PLAYWRIGHT_BROWSERS_PATH`. The download starts when the daemon starts; a browser action
that comes first waits for it. **Browser** in the Agent's side panel shows the download or why it
failed.
`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` in the daemon's environment turns the download off. On a Linux
machine without a desktop, the downloaded Chromium can still miss system libraries; its start error
names them, and `npx playwright install-deps chromium` installs them.

## How it works

- The browser starts at the Agent's first browser action. The daemon starts the installed binary
  itself on the Agent's profile and drives it with the DevTools protocol over a pipe, so the
  browser opens no debugging port ([security](security.md#who-can-reach-bazilion)).
- `browser_snapshot` returns the page's accessibility tree. Elements carry refs such as `[ref=e5]`
  that the other tools act on, and every action answers with a fresh snapshot. A long snapshot comes
  in pages of about 24,000 characters; `browser_snapshot {"page": 2}` reads the next one.
- Reading and checking a page: `browser_text` gives the readable text of the page or of one
  element; `browser_errors` the console errors and warnings and uncaught page errors since it was
  last asked; `browser_network` the recent requests with their status or failure, filtered by text
  or method; `browser_take_screenshot` with a `ref` captures one element.
- `browser_wait` waits up to the `seconds` it is given until a text or an element shows, the
  address contains a text, the page settles, or its downloads finish, and says what did not happen.
- `browser_emulate` shows the tab as a device (`"iPhone 15"`, `"Pixel 7"`; Playwright's list), or
  at a width and height, with or without touch, light or dark, in a locale and a time zone, until
  `reset: true` or the tab closes.
- `browser_pdf` saves the page as a PDF, and a file a page downloads is saved: both with the
  Agent's uploads (`uploads/browser/` in its folder, `/inputs/browser/` in Docker), and the result
  says where. `deliver_file` sends one to you by that path.
- `browser_upload` gives a page files of any size: an attachment, a picture, a video, a document
  to import. The Agent names the file field, or the button or area that opens the file dialog,
  and one or more files of its workspace or uploads; the dialog is answered for it and never
  shows, so nobody has to pick the file by hand. An area that takes files only when they are
  dragged onto it is given them with `drop`: the browser drops them there as a hand would. What
  the browser gets is a copy made when the tool is called, kept in
  `~/.bazilion/browsers/uploads/` while the Agent's page is open: what stands at the file's
  place afterwards is not what the page sends. In [your running
  browser](#your-running-browser) a page is sent the files themselves where that can be. A
  file dialog that a plain click or key opens is not shown either: the Agent is told to give
  the files with `browser_upload`.
- [Helpers](agent-engine.md#helpers) browse at the same time as their Agent, in its one browser,
  each in tabs of its own: a helper lists, reads and acts only on the tabs it opened and those
  their pages opened (a pop-up too whose page closed at once), with its own snapshot, console,
  requests, errors and downloads, and never on another's. One's long `browser_wait` holds up no
  other. A helper's tabs close when it ends; the Agent's own turns share theirs from turn to turn.
- A browser idle for `BAZILION_BROWSER_IDLE_MS` is stopped, and an Agent's tabs in your Chrome
  idle that long are closed. At most `BAZILION_BROWSER_MAX_SESSIONS` of the Agents' own browsers
  run at once; when another Agent needs one, the least recently used idle browser is stopped.
  Agents' tabs in your Chrome do not count: they start no browser. A call left unanswered for two
  minutes (a hung page) closes the tabs of the turn or helper that made it, and so does stopping
  that turn while an action runs; the next call opens a tab again, and the others go on. A
  browser that does not even close them in as long again is stopped, and the next call starts it
  again.

## Settings

Set them on **Setup → What Agents can do**, **Browser** (`/config?open=browser`), where the rarer
ones are under **More settings**, or with `bazilion config set <KEY> <value>`:

| Key | Default | Meaning |
| --- | --- | --- |
| `BAZILION_BROWSER_ENABLED` | `true` | Give Agent turns the browser tools. |
| `BAZILION_BROWSER_EXECUTABLE_PATH` | discovery | Browser binary to run. Without it: see [Which browser](#which-browser). |
| `BAZILION_BROWSER` | `own` | `chrome` makes conversations start in [your running browser](#your-running-browser); a conversation can [switch](#its-own-or-yours-per-conversation). |
| `BAZILION_BROWSER_ATTACH_URL` | extension | DevTools address of a browser started with a debugging port, such as `http://127.0.0.1:9222`, used instead of your Chrome. Without it, Agents work in your Chrome through [Bazilion's extension](#your-running-browser). |
| `BAZILION_BROWSER_TAB_GROUPS` | `bazilion` | In your Chrome, Agents' tabs go into one tab group, "Bazilion"; `team` gives each Team a group of its own. |
| `BAZILION_BROWSER_HEADLESS` | `true` | `false` opens a visible window on the desktop the daemon runs in. Not used with a running browser. |
| `BAZILION_BROWSER_ALLOW_PRIVATE_NETWORK` | `false` | Let pages reach loopback and private addresses by turning the SSRF proxy off. Local development only. |
| `BAZILION_BROWSER_IDLE_MS` | `900000` | Stop a browser after this much inactivity (15 minutes). |
| `BAZILION_BROWSER_MAX_SESSIONS` | `4` | Agents' own browsers running at the same time; their tabs in your Chrome do not count. |

Changes apply from the Agent's next turn. A new executable, `BAZILION_BROWSER_HEADLESS` or
`BAZILION_BROWSER_ALLOW_PRIVATE_NETWORK` value restarts an Agent's own browser at its next action,
and a new `BAZILION_BROWSER_ATTACH_URL`, `BAZILION_BROWSER_TAB_GROUPS` or
`BAZILION_BROWSER_ALLOW_PRIVATE_NETWORK` value reopens its tabs in your Chrome; the other settings
need no restart.

To sign an Agent in to a site in its own browser, set `BAZILION_BROWSER_HEADLESS=false`, let the
Agent open the site, and sign in in the window that appears. The login stays in that Agent's
profile.

## Your running browser

With `BAZILION_BROWSER=chrome`, or in a conversation you switched to it, Agents work in your
Chrome, signed in wherever you are, through Bazilion's extension. Once it is added, Chrome asks
nothing: not after Bazilion updates or restarts, nor after Chrome or the computer does.

1. Add the extension to Chrome, once. Bazilion keeps it in its home, in `chrome-extension/`:
   **Setup → What Agents can do**, **Browser** shows the folder with a button to copy it, as
   the end of first run does, and so does `bazilion chrome-extension`. In Chrome, open
   `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick that
   folder (in that dialog, ⌘⇧G on a Mac or Ctrl+L on Linux lets you paste the path). It shows
   there, and in Chrome's extensions menu, as Bazilion, with Baziu for its icon. Leave
   **Developer mode** on: with it off, Chrome's Safety check lists the extension as one it cannot
   verify and suggests removing it.
2. Choose **My running Chrome** on the **Browser** card, or run
   `bazilion config set BAZILION_BROWSER chrome`; or ask an Agent in a conversation to use
   your Chrome.

An Agent asked to use your Chrome while the extension is not connected asks you nothing: it
tells you these steps in the conversation, with the folder. Once it is added, ask again. Once an
extension has connected to this Bazilion, it is taken as added: when Chrome cannot be reached
then, the Agent says that Chrome is not open or the extension is reconnecting (it comes back by
itself within half a minute), and so does **Browser** in its side panel, instead of the steps.

The card, `bazilion chrome-extension` and `bazilion doctor` say whether a Chrome is connected. The
extension connects by itself whenever Bazilion and Chrome both run, to this Bazilion only: beside
it Bazilion writes its address and a key that only your home holds (`connection.json`), and each
side proves it holds that key before anything else is said. No other program on the computer can
drive your Chrome through it, nor pass itself off as Bazilion while Bazilion is stopped. Chrome's
remote-debugging switch (`chrome://inspect/#remote-debugging`) is not needed: leave it off.

A release of Bazilion that changes the extension writes the new one into the folder, and Chrome
takes it at its next start; until then the card says that the one running is from another
release, which a reload at `chrome://extensions` also fixes. One Chrome is connected at a time:
with the extension in two profiles or two browsers, the first to connect is used and the other
waits for its turn.

To take it away, choose **Remove** for Bazilion at `chrome://extensions`; Agents then work in
their own browsers only.

For another browser, or a profile you keep the extension out of, start the browser with
`--remote-debugging-port=9222 --user-data-dir=<directory>` and set
`BAZILION_BROWSER_ATTACH_URL=http://127.0.0.1:9222`: Bazilion connects to that port instead.

What changes in this mode:

- An Agent sees and drives only the tabs it opens and the tabs those open (a link to a new tab, a
  pop-up). Your own tabs are never listed, read or closed: through the extension, Bazilion does
  not even see them. The Agent's tabs open in the background, in a tab group named "Bazilion":
  in the window that has it, or in the window you last used. With **A group per Team** under
  **Agents' tabs in your Chrome** (`BAZILION_BROWSER_TAB_GROUPS=team`), each Team's Agents get a
  group of their own, "Bazilion · " and the Team's name, in a colour of its own. A tab an Agent's
  page opens joins its group; a tab you drag out of the group stays the Agent's. A helper's tabs
  are its Agent's too, in the same group, and close when the helper ends.
- On every site you are signed in to, the Agent acts as you. It is told to post, send, buy, delete
  or change settings only when you asked for exactly that. Use this mode with Agents and tasks you
  trust.
- While an Agent works in your Chrome, Chrome shows its bar "Bazilion started debugging this
  browser"; **Cancel** there takes the Agent's tabs from it, and they stay open as yours.
  Otherwise an Agent's tabs close when its session ends (idle timeout, **Stop it**), when
  Bazilion stops or updates, and when the extension loses Bazilion (after the computer slept,
  say): nobody would work in them again. Tabs open when Chrome itself quits are not closed:
  Chrome brings them back if it continues where you left off, and they are yours then.
- There is no proxy between your browser and the network. Bazilion checks each request of an
  Agent's tab against the same rules and refuses loopback and private addresses, but a service
  worker's requests, the first request of a tab that a page opened, and a host name whose address
  changes after the check are not covered.
- A download that starts in an Agent's tab is cancelled, and deleted if it finished first. Yours go
  where your browser saves them, and your tabs keep their own settings, such as dark mode. Chrome
  does not say which tab started a download, so a download of yours from the same address, started
  within moments of an Agent's, is taken for the Agent's. A download that a page starts in a tab
  it has just opened can get through before Bazilion knows the tab is the Agent's.
- Files an Agent gives a page (`browser_upload`) go through the extension as it is, with no
  update. A page is sent the files themselves when they come to less than 50 MB for one call
  (Playwright's limit for that): your tab then has them, whatever happens to Bazilion. Larger
  files, and files dropped on a page, Chrome reads itself from Bazilion's copy, at any size.
  The copy is kept while Bazilion holds the tab: a page that still has such a file to send
  when you press **Cancel** on Chrome's debugging bar may not find it any more, and the Agent
  gives it again. Chrome reads a file for an extension
  that may read files, which one loaded with **Load unpacked** may: if you switched **Allow
  access to file URLs** off for Bazilion (`chrome://extensions`, **Details**), the Agent is
  told that it must be on for those. A Chrome that cannot see Bazilion's home (one boxed in
  by Flatpak) cannot read them.
- A browser reached at `BAZILION_BROWSER_ATTACH_URL` may be on another computer: it is sent
  the files themselves or not at all, less than 50 MB for one call, and takes none dropped.
- Chrome lets no extension open a `data:` address as a page, so an Agent cannot open one there.
- `BAZILION_BROWSER_HEADLESS` and `BAZILION_BROWSER_EXECUTABLE_PATH` are not used, and an Agent's
  saved profile is left as it is for when it works in its own browser again.

## Network

In an Agent's own browser, all traffic goes through a proxy in the daemon. It refuses loopback,
private and link-local addresses, including host names that resolve to one, and connects only to the
address it checked. Navigation to `file:` and similar local schemes is refused. WebRTC is removed
from pages and QUIC is off, so no traffic goes around the proxy; downloads go through it like any
request, and are saved with the Agent's uploads, never in the browser's own Downloads folder.
Service workers can register and keep running, but their requests go through the same proxy.
`BAZILION_BROWSER_ALLOW_PRIVATE_NETWORK=true` turns off the proxy and the URL check, so `file:`
pages open too; WebRTC and QUIC stay off.

## Profile

`~/.bazilion/browsers/<agent-id>/` holds the profile (`user-data/`) and the browser's own home
directory (`home/`). It contains the Agent's cookies, logins and site data. It is separate from the
Agent's and the Team's files, is never mounted into the Docker sandbox and is left out of backups.
Saved passwords stay in the profile, not in your desktop keyring. Beside the profiles,
`~/.bazilion/browsers/uploads/` holds the copies of files that pages still open were given by
their path (`browser_upload`). A turn stopped while it copies a file leaves nothing of it there,
and the folder is emptied when Bazilion starts.

- **Stop** quits the browser and keeps the profile. Archiving the Agent does the same.
- **Reset** quits the browser and deletes the profile. Deleting the Agent deletes it too.
- Moving the Agent to another Team keeps both the browser and the profile.
- `bazilion uninstall`, which refuses while the daemon runs, deletes the profiles with the rest of
  the Agent data.

A browser left running by a daemon that crashed is killed the next time that Agent's browser
starts, or when its profile is reset or the Agent is deleted.

## Status, stop and reset

On the web, **Browser** in the Agent's side panel shows whether the browser runs, whether a
profile exists, which browser and mode are used and the last launch error, with **Stop it** and
**Forget its sign-ins** buttons. From the CLI:

```sh
bazilion agent browser status <agent>   # JSON; never starts the browser
bazilion agent browser stop <agent>
bazilion agent browser reset <agent>    # asks you to type the agent id; --yes skips the prompt
```

Stop and reset are refused while the Agent has a turn running.

## Limits

- Sites may still block the browser or show CAPTCHAs, consent walls or logins. The Agent is told to
  stop there and tell you, not to get around them.
- An action uses the refs of the latest snapshot; if the page changed meanwhile, the click can land
  on a changed page. A failed action may still have taken effect, and the Agent is told to check the
  fresh snapshot before trying again.
- Screenshots larger than 4 MB are refused; take one of the visible area instead of `full_page`.
- `browser_upload` takes a file from the Agent's workspace or uploads, never from elsewhere on
  the computer; a copy of a large one takes its room on the disk while its page is open. A drop
  goes to the middle of what shows of the area the Agent names, once the page says it takes
  files there, for as long as any action may take; a page that takes them nowhere is left as
  it was, and an area inside a frame is named itself, not the frame. A file
  dialog is caught while the Agent's own click or key is carried out: one that a page opens
  later by itself still shows, in your Chrome on your screen.
- `browser_pdf` needs the Agent's own browser running headless: a visible window
  (`BAZILION_BROWSER_HEADLESS=false`) and your running browser cannot print to PDF.
- A call that waits longer than `browser_wait` was asked to, by two minutes, closes its tabs as a
  hung page would.
- Results are bounded: page URLs and titles are cut at 500 characters, console messages at 2,000,
  and any other text or error at about 28,000 (long snapshots come in pages instead).
- Linux and macOS are supported, and both are tested in CI.
