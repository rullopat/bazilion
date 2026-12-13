---
"bazilion": patch
---

Agents' tabs no longer pile up in your Chrome. Whenever Bazilion stopped or updated, or the
extension lost it (after the computer slept, say), the extension let go of every Agent's tab and
left it open, and nothing closed it later: each time added more. Bazilion now closes them when
it stops, and the extension closes the ones it held when it loses Bazilion, as an Agent's tabs
already closed when it stopped working in them for a while. **Cancel** on Chrome's debugging bar
still leaves the tabs open, as yours.

The daemon's part works at once. The extension's part takes effect at Chrome's next start, or
after reloading Bazilion's extension at `chrome://extensions`. Tabs left open before this release
stay open until you close them: closing a Bazilion tab group closes all of its tabs.
