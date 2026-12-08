---
"bazilion": patch
---

Fixed: **`bazilion open` on a Linux computer without a browser says so, also when the daemon gave no sign-in link.** With a link, `bazilion open` has told since 0.82.0 whether a browser asked for it. Without one (a home whose `auth.json` cannot be read) it started the command that opens a browser and said "opened" whatever that command answered, and the installer believed it. The plain address now goes the same way as a link: a command that could open no browser is said to have opened none, and one that is the browser itself, running on, is known to have opened once the browser asks. Where a browser was started and never asks, `bazilion open` waits until you stop it.
