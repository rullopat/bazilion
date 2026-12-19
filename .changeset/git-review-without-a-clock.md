---
"bazilion": patch
---

Fixed: on a busy computer, the Changes view could say "This repository layout is not supported (git_timeout)". Reading a repository had five seconds in all, and two and a half to copy its Git metadata, and ran out while the computer was busy, an Agent's work for instance. It now takes as long as the computer takes. A read the page no longer waits for, because it moved on or was closed, is stopped, Git commands included.
