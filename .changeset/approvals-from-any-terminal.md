---
"bazilion": patch
---

**Approvals from any terminal.** `bazilion approval list` shows the commands and MCP tool calls waiting for your approval, of every Agent or of one (`--agent`), with what each would do and its risks; `bazilion approval allow <id>` and `bazilion approval deny <id>` answer one, named by its id or the beginning of it. `allow --always` keeps a rule for the beginning the approval suggests (or, for an MCP tool, stops it asking first, for every Agent), and `--prefix <words>` keeps one for other words, as **Always** does on the card and on Telegram. A follow-up queued from the CLI, which waits for an approval, can now be answered without the web UI or Telegram. `GET /api/shell-approvals` without `agentId` lists those of every Agent.
