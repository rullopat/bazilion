---
"bazilion": patch
---

Fixed: **a request that finds no daemon is told so.** While the daemon was away (stopped, starting again, or in the instant it stops for an update), the web UI answered every request of a page with a 500 whose only text was `{"status":500,"unhandled":true,"message":"HTTPError"}`, and the web server printed the failure with its stack each time: for as long as the daemon was away when the web UI runs beside a daemon started with `bazilion serve`, since an open page keeps asking. It now answers 502 with "Bazilion is starting, or its daemon does not answer. Try again in a moment.", and prints nothing.
