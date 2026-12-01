---
"bazilion": patch
---

**"Bazilion was updated. Reload" no longer comes back after the reload.** After an update, a page that had been reloaded, and so already ran the new release, was told to reload again whenever it showed a saved file it had shown before the update, for up to an hour, and reloading changed nothing. The browser keeps the start of a saved file for an hour, and the page read in that kept answer which release had sent it.
