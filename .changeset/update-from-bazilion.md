---
"bazilion": minor
---

**Bazilion says when a newer release is out, and updates itself.** When it starts and once a day it asks the npm registry for the latest release; **Update** then shows at the top of every page and on the Version card of **Setup → System**, with a link to What's new. **Update now** there, or `bazilion update` in a terminal, waits for the turns that are running, installs the release and starts Bazilion again, in about a minute; open pages say that Bazilion is updating and come back by themselves. A release that does not start is replaced by the one before, with the database as it was. Where Bazilion cannot replace itself (a source checkout, an install that needs `sudo`, a daemon started with `bazilion serve`) it says why and gives the command. **Look for new releases** on the card, or `BAZILION_UPDATE_CHECK`, switches the look off; nothing is installed by itself.
