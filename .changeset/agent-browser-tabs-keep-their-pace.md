---
"bazilion": patch
---

Fixed: **a tab that is not in front works at full pace in an Agent's own browser.** An Agent's turns and each of its helpers work in tabs of their own in one browser, and only one tab is in front. Chrome slows the timers of the others to one a second and gives their pages what is left of the processor, so a page a helper was working on while another tab was in front loaded and reacted slowly, and waits written for a page at full pace could run out. Bazilion now starts that browser with Chrome's switches that turn this off; measured on a page that counts a 50 ms timer for three seconds, the tab behind got 26 to 28 ticks before and 60, the same as the tab in front, now. Your own Chrome, driven through Bazilion's extension, is not changed.
