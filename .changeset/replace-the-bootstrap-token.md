---
"bazilion": minor
---

**The bootstrap token can be replaced.** The token in `auth.json` could not be revoked, and the saved keys are encrypted with it, so one that leaked had no fix. **Replace** on its row under **Setup → Access**, or `bazilion token replace`, writes a new one to `auth.json`: the old one stops signing in at once, the browsers signed in with it are signed out (other than the one that asked), and every saved secret is encrypted again with the new one. The file and the database change together or not at all, also across a power cut, and a backup always holds the `auth.json` its database goes with. The `auth.json` from before is kept in `upgrades/`, for the database copies made until then.
