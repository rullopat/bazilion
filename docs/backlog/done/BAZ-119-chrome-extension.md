---
id: BAZ-119
title: "Your Chrome, allowed once: the Bazilion extension"
status: done
created: 2026-12-03
shipped: 2026-12-03
release: v0.75.0
---

# BAZ-119 — Your Chrome, allowed once: the Bazilion extension

## Outcome

Chrome asked to allow every connection through `chrome://inspect/#remote-debugging`, so after
every update or restart. Settling it joined 1.0 on 2026-12-03, even as a large piece of work.
Chosen: an extension, added by hand, with its tabs in a group, at least one for Bazilion and
optionally one per Team.

## As built

- An extension of Bazilion's own (`src/lib/browser/chrome-extension/`, plain JavaScript checked
  against `chrome-api.ts`) drives Agents' tabs through `chrome.debugger`, which asks nothing per
  connection. The daemon writes it into the home with `connection.json` (address, and a key kept
  with the secrets); the owner adds it once with Load unpacked. Setup → Tools, `bazilion
  chrome-extension` and `bazilion doctor` show the folder, the steps and whether it is connected.
- It connects to `/chrome-extension` on the daemon's port and reconnects by itself (backoff, and
  Chrome's alarm when its worker sleeps). Both sides prove the key with an HMAC over both nonces;
  until the daemon's proof is checked the extension handles one message at a time.
- `extension-relay.ts` serves Playwright a browser made of the extension's tabs: what Playwright
  asks of the browser is answered there, what it asks of a tab goes to that tab's session, and a
  second session on a tab shares it. Bazilion never sees the owner's tabs.
- Popups join the Agent through `webNavigation`; downloads are cancelled through the downloads
  API, matched to the tab's report by address within moments. Tabs go into a group, "Bazilion"
  or one per Team (`BAZILION_BROWSER_TAB_GROUPS`).
- Finding Chrome through `DevToolsActivePort` is removed; `BAZILION_BROWSER_ATTACH_URL` stays.

## Decided while building

- No self-reload: a new extension is taken at Chrome's next start, and one from another release is
  turned away with "reload it" (`chrome.runtime.reload` unloaded a test-loaded extension).
- One Chrome at a time, the first to connect; a key per home, not shown and not replaceable alone.

## Limits

- Chrome lets no extension open a `data:` address as a page. A download of the owner's from the
  same address within moments of an Agent's is taken for the Agent's; one a page starts in a tab
  it has just opened can get through.
- Tried in headless Chrome 158 only: Chrome's "started debugging" bar was not seen.
