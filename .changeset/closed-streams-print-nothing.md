---
"bazilion": patch
---

Fixed: **a closed tab no longer prints an error.** Where `bazilion dashboard` runs, and in the log of the background service, the web server printed `Error: aborted` each time a page that held the live feed was closed or reloaded, and `Client connection prematurely closed.` for a page that left while it read an Agent's answer. An update is when open pages reload, so the lines came in a row right after "Bazilion was updated" and looked like the update had failed. Nothing had: the page was gone and its request to the daemon was ended, as it should be. The web server now ends such an answer without a word. An answer the daemon breaks off is still reported, and still reaches the page as a broken one.
