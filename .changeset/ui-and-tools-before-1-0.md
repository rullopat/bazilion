---
"bazilion": minor
---

**The web UI and tools before 1.0.** What a review of the whole application found in the web UI and in the tools Agents use, fixed.

Tools:
- **Helpers that browse at the same time each work in tabs of their own.** Before, they shared one tab and one snapshot inside their Agent's browser, so one helper could read or click another's page. Now each helper's tabs, snapshot, console, requests, errors and downloads are its own. One helper's long wait no longer holds up the others. Stopping a helper closes its tabs only, and its tabs close when its turn ends. In your Chrome a helper's tabs are still its Agent's tabs, in the same group.
- **Background video and sound survive a network blip and are told about after a stop.** A status check or download that fails on the network, or gets a 429 or 5xx, is asked again at the provider's polling interval, so a job you pay for is no longer reported as failed while the provider goes on making it. The job ends only when the provider says done, failed, expired or unknown. When Bazilion stops, the jobs stop, and at the next start the Agent is told what happened. An update waits for media being made, as it waits for turns, and says so.
- **MCP tools that send or change things ask first** for many more verbs: push, deploy, execute, run, apply, drop, submit, pay, purchase, order, book, charge, refund, approve, close, comment, commit, click, type, fill, terminate, kill, restart, revoke, follow, tweet, like, evaluate, navigate and others, and a name that joins two actions (`search_and_replace`) asks when either does. Read-only names such as `get_type`, `list_order_items` or `get_run_logs` still run without asking.
- **When Bazilion stops, the Agents' tabs in your Chrome stay open**, as the guide said, also those of a call or a helper it stopped: the extension lets go of them. Stopping a conversation's or an Agent's session still closes its tabs.
- **The browser status speaks to you, not to the Agent.** It no longer shows the Agent's instructions, and once Bazilion's extension has connected to this home, a lost connection says "Chrome is not open, or the extension is reconnecting" instead of the install steps.
- A page slow to answer through the extension no longer loses the snapshot after an action.

Web UI:
- **The window meter is never cut.** It sits under the composer, where it shows whole at every width, phones included.
- **Teams can be renamed**: in the Team's settings, or with `bazilion team edit <team> --name <name>`. **Use template** asks for the new Team's name and ID, as **Create a Team** does, and `bazilion team-template spawn` takes `--name`. Team names are unique whatever their case, and `bazilion team list` shows them. A Team made without a name takes its ID, numbered when another Team has that name.
- **The conversation menu shows every conversation**: **Show older** adds the next ones. `/new` starts a new conversation and leaves what you typed after it in the message box; `/compact` compacts in place without reloading the page, and what you type after it says what the summary keeps. The notes of slash commands are written in plain words, and `/context` counts a skill as what a turn carries of it.
- **Download backup encrypts** to the age recipient saved under **Setup → System** when there is one (`GET /api/backup?encrypted=true`).
- **Team templates can be exported and imported** from **Manage → Team templates**, as the same file `bazilion team-template export|import` writes and reads.
- First run says when it could not make your first Agent, with **Try again**.
- Manage → Agents keeps your order. Jump to shows the word it found. The Team template map is drawn as a Team's Connections map is, readable on a phone; both are **Map / Table**. Attention kinds have one name each. Agent and Team are written with capitals, a Team in the list says "4 Agents" when nothing is happening, and a link to an Agent or template that no longer exists says so. Texts that pointed to places that do not exist are fixed. Token counts are written one way everywhere (`24k`, `1M`), the CLI's `provider models` included. The placeholder for a Telegram topic name shows the real built-in name.
