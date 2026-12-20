---
"bazilion": patch
---

**A Telegram outage no longer fills the log.** While Telegram cannot be reached, the bot asks again every few seconds, and wrote a line at every try: `Network request for 'getUpdates' failed!`, which never said why. The log now says why once, again only when the reason changes (such as `getaddrinfo ENOTFOUND api.telegram.org`, a refused or reset connection, or `Telegram answered 502: Bad Gateway`), and how long it lasted when updates come again. The bot token never shows in it.
