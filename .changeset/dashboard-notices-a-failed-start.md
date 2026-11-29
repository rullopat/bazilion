---
"bazilion": patch
---

**`bazilion dashboard` waits for a daemon that is still starting, and says at once when it has ended.** It used to give up after twenty seconds either way: too long for a daemon that had already failed, and too short for one upgrading a large database.
