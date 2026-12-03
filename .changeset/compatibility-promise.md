---
"bazilion": minor
---

**Bazilion's compatibility promise, and the fixes a review before 1.0 found.** A new guide, Compatibility, says what every 1.x release will keep working, from 1.0: your home, upgraded in place and never reset; CLI commands and their flags; setting names and values; the files Agents read and write; backups; Linux and macOS. A change that would break any of it waits for 2.0; the HTTP API and `--json` output, the web UI and defaults may change in any release.

Fixed:
- **Long conversations with pictures.** Each turn's last message carried every picture of the whole conversation, and the daemon refused one over 40 MB: from then on every turn of that conversation was reported as failed, and above 64 MB the conversation could not be opened. A conversation now says where each picture is, and the daemon serves each one on its own, whatever the conversation's size.
- **Backups that could not be restored.** Restore refused a symbolic link pointing outside the home, such as the one in any Python environment an Agent made, and hard links. It now keeps both as they were, and still never writes through a link. `backup restore --force` refuses a folder that is not a Bazilion home instead of deleting it.
- **Bazilion refusing to start after a crash** whose `daemon.pid` named a process number another program had taken since. Closing the terminal that runs `bazilion dashboard` or `bazilion serve` now stops Bazilion cleanly.
- **A reply between Agents is handled in the conversation that asked**, also when you have moved to another one since; each message keeps the conversation it was sent from (schema 12). Mail an inbox turn had when Bazilion stopped is delivered again at the next start instead of being lost.
- **The CLI sends your token only to the Bazilion of its home**, on the port it says it listens on, never to whatever answers on its usual port while it is stopped.
- An Agent's tabs never open Bazilion's own pages, even with private addresses allowed: in your Chrome they are signed in as you.
- Archiving, deleting or moving a busy Agent is refused before its helpers are stopped; a helper's conversation cannot be continued while the helper still works in it; an archived Agent runs no turn, also through `bazilion agent chat`; a schedule or wake whose conversation can no longer be read runs in the selected one instead of never.
- `bazilion config set NAME` and `bazilion telegram config set` ask for a value left out without showing it, so a key need not be on the command line. Trust, proxy and Docker settings cannot be an Agent's secret's name. An unreadable `update.json` keeps the release from before the update, and the file is written so a power cut leaves it whole. The startup message for an unknown database no longer suggests a reset.
- A browser that signs in again (each start of `bazilion dashboard`, `bazilion open`, the Bazilion app) ends the session it had, so **Browser sessions** lists one per browser; the times on **Setup → Access** are in your time zone.
- The Telegram guide says how an Agent's topic follows its active conversation.
