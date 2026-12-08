---
"bazilion": patch
---

Fixed: **a turn stopped while an Agent copies a large file for the browser stops at once, and leaves nothing of the copy.** `browser_upload` hands a page a copy of the file, and a video of several gigabytes takes a while to copy. The copy was made in one go, during which the turn heard nothing: **Stop** ended it by force after three seconds, and the half-made copy stayed in the home until Bazilion next started, which under a background service can be days. The copy is now made a piece at a time, a stop ends it and removes it, and whatever a turn that was ended by force left behind is removed as soon as it is gone.
