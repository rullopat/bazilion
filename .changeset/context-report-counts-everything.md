---
"bazilion": patch
---

Fixed: the context report (`/context` in the chat, `bazilion agent chat-context`) left out part of what a message sends, and counted some of it twice. It now counts each part once, with every tool of a chat turn and its description, and the project's `AGENTS.md` files.
