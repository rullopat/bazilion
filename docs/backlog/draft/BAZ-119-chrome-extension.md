---
id: BAZ-119
title: "Your Chrome, allowed once: the Bazilion extension"
status: draft
created: 2026-12-03
release: v1.0.0
---

# BAZ-119 — Your Chrome, allowed once: the Bazilion extension

## Outcome

Asked for on 2026-12-03, for 1.0: "from time to time I need to give access again to connect to
Chrome, I would like to have it settled before 1.0 release, even if it would be a big chuck of
work", then "go with the extension, by hand". Agents work in your Chrome after one install. Chrome
asks nothing after Bazilion updates or restarts, or after Chrome or the computer restarts.

Today Bazilion connects through `chrome://inspect/#remote-debugging`. Chrome asks to allow each
new connection and keeps no answer. Since 0.71.2 Bazilion holds the allowed connection, but loses
it whenever Bazilion updates or restarts and whenever Chrome restarts.

## Proposed

- **An extension of Bazilion's own** drives Agents' tabs through `chrome.debugger`. That API asks
  nothing per connection, and its flat sessions (Chrome 125) reach frames and popups. Chrome's
  remote-debugging switch can be turned off again.
- **Installed by hand, once.** Bazilion writes the extension into the home (`chrome-extension/`).
  The Browser card under Setup → Tools and `bazilion chrome-extension` give the folder and the
  steps: `chrome://extensions`, Developer mode, Load unpacked. No Chrome Web Store. An update
  rewrites the folder, and the extension reloads itself. Both, and `bazilion doctor`, say
  whether the extension is connected and which version it runs.
- **Paired by a file, with no code to type.** Next to the extension, Bazilion writes its address
  and a key only the home holds. The extension connects to the daemon on loopback and reconnects
  by itself; each side proves it holds the key first, so no other program (nor one answering on
  Bazilion's port while it is down) can drive your Chrome. The key stays out of tool environments.
- **A relay in the daemon** is what Playwright connects to, on loopback with a secret path as in
  `cdp-bridge.ts`. It turns Playwright's browser-wide commands into calls on the extension's tabs.
- **What stays:** an Agent sees only the tabs it opened and the tabs those opened. Requests from
  its tabs are checked, and its downloads are refused. Moving a conversation to your Chrome asks
  you first. `BAZILION_BROWSER_ATTACH_URL` stays for a browser started with its own port.
- **Removed:** finding Chrome through `DevToolsActivePort`, and the minute to answer its prompt.
- **Chrome's bar** "Bazilion started debugging this browser" replaces "controlled by automated
  test software", and shows only while an Agent works: its tabs are let go when its session ends.

## Check first, in a spike

- Whether `chrome.debugger` covers what Playwright sends: new tabs and popups, frames in other
  processes, request interception, and refusing a download without the `Browser` domain.
- Which tabs show the bar. Whether the service worker keeps a loopback WebSocket open for days
  (WebSocket messages keep it alive since Chrome 116), and whether Local Network Access asks.
- Whether `chrome.runtime.reload()` picks up a rewritten folder, and whether the ID stays the same.

## Tests

Browser tests load the extension into Chromium (branded Chrome no longer takes
`--load-extension`) and run today's checks of your Chrome through it, plus: Bazilion restarted
while Chrome stays open, Chrome restarted while Bazilion runs, a wrong key on either side.

Later: the Chrome Web Store, if installing by hand is a bother; Edge, Brave and other Chromiums.
