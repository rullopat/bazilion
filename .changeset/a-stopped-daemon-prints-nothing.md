---
"bazilion": patch
---

Fixed: **an update no longer prints a stack for every open page.** When the daemon stopped while pages held the live feed or the answer of a turn, as it does in every update, the web server printed `TypeError: terminated` with its stack, once for each of them, where `bazilion dashboard` runs and in the log of the background service. It prints nothing now. The page's answer is cut as before, so the page connects again once Bazilion is back. The stacks come from the release that is left, so the update to this one still prints them, one last time.
