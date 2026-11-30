---
"bazilion": patch
---

**An Agent's browser no longer opens a debugging port.** Before, each Agent's Chrome listened on a port of this computer that answered anyone: another user of the same computer could attach to it and use its pages and logins, and the Security guide advised switching the browser off on a shared computer. The daemon now drives the browser over a pipe, and the one address it opens for that answers only to a secret that never leaves its memory.
