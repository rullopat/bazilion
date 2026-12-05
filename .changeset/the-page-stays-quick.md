---
"bazilion": patch
---

Fixed: **the page stays quick with a lot in it** (BAZ-121). With a long conversation, many Agents, files, changes or requests, much of the page was drawn again for things that changed one item or none:

- **Typing beside a long conversation** drew the whole conversation again and parsed every reply's Markdown once more: a key beside a few hundred messages took over a tenth of a second to show. A key now draws the message box alone, a reply parses its own Markdown, and a turn of many steps draws each step once.
- **Another Agent at work** drew again every row of the list of Agents, the Overview, a Team's page and day, the side panel's tab, Files, the requests to the model, the Connections map and the conversation's steps, about once a second. Now only what that Agent's state changes is drawn.
- **A choice or a key typed beside a long list** drew the list again: choosing an Agent or a file, a side panel tab, the review note in Changes, a note's text in the shared memory, a follow-up or a question being answered, a search in Manage, Jump to, or a provider's models, a template's name beside its models, skills or connections. Now the rows that change are drawn.
- **Dragging the list's width** drew the whole page at each move; it is drawn once, when you let go.
- **Pointing at an Agent in the list** loaded its whole conversation in advance; it loads nothing now.
- **A long conversation was sent whole again** at each step of a turn that Telegram, a schedule or another tab ran, and at the end of each turn sent from the page: about 10 MB at a time for a conversation of a few thousand messages. The page now says which messages it has, and gets only what follows them. The Team tab reads the notes it shows, not every note of the shared memory, after each turn.
- The sheets of an Agent's secrets and skills, MCP servers with many tools, and Telegram's allowed users draw only what changes too.

`pnpm test:perf` checks all of this against a home grown large: each check fails on 0.79.0.
