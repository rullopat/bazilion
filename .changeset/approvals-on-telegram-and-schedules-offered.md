---
"bazilion": patch
---

Fixed: an Agent answering a Telegram message could not get a command or an MCP tool approved. The approval was refused at once and never reached the topic. It now goes to the topic at once, with Allow once, Deny and Always.

Added: **Always allow this tool** for an MCP tool that asks first, in the chat, with `a` in a terminal chat and on Telegram. The tool asks no more, for every Agent, as if you unticked it under Setup → Tools.

Fixed: when you only said that a task comes back ("every Monday I need…"), Agents sometimes added a schedule on their own. They now offer one and set it once you say yes.
