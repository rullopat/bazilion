---
"bazilion": patch
---

**`bazilion dashboard` waits for a daemon that is still starting, says at once when it has ended, and ends when the daemon does.** It used to give up after twenty seconds either way: too long for a daemon that had already failed, and too short for one upgrading a large database. And when the daemon died while the web UI ran on, it kept running with nothing behind the pages: now it stops the web UI and ends, so the Bazilion app's service, or the Linux service, starts both again. A stop that comes while Bazilion is still starting stops what was started so far. The Bazilion app's service gives Bazilion a minute to stop, as the Linux service does, in place of launchd's twenty seconds.
