---
"bazilion": patch
---

Fixed: **a list changed elsewhere and changed back at once could stay as it was in between.** An open page draws its Teams, Agents and templates again when the daemon says they changed, from the terminal, another tab or an Agent. The daemon said so by what the lists are, so two changes a moment apart that cancel each other (a Team moved and moved back) looked like nothing had happened, and a page that had loaded the lists between the two kept showing the first until something else changed. The daemon now counts every change it sees, as each write arrives, and a page hears of both.
