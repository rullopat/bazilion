---
"bazilion": patch
---

Fixed: **an open conversation could miss the last message of a turn started elsewhere.** What a turn started from Telegram, a schedule, another Agent's message or the terminal writes shows in the open conversation as it is written. When the turn wrote its last message at the moment the page was being answered with the one before, the daemon told the page how long the conversation had become without giving it that message, and the page, believing it had everything, did not ask again: the reply showed only at the next change or after a reload. The daemon now reads the conversation's length before its messages, so the page asks once more and gets it.
