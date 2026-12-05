---
"bazilion": minor
---

Changed: **quick with a lot in it, part two** (BAZ-122). What 0.80.0 left on the daemon's side of long conversations and busy Agents:

- **What follows is read without the rest.** A page that has a conversation's first messages already got only what follows them, but the daemon still read the whole conversation file to find them, at each step of a turn Telegram, a schedule or another tab ran: with a few thousand messages, most of every refresh. The daemon now keeps where each message of an Agent's conversation ends in its file, and reads only what was appended and what follows the page's messages. A file Pi wrote again, one that shrank, or a conversation that went on from an earlier message is read whole, as before.
- **The Agent tab counts without reading the lists.** After each turn, of any Agent, the tab read the Agent's schedules (with their last runs), unread messages and secrets to count them. It asks for the counts alone now (`GET /api/agents/:id/counts`); each list is read when its sheet opens.

A daemon test counts what is read for what follows, and `pnpm test:perf` checks what the Agent tab asks for after a turn: both fail on 0.80.0.
