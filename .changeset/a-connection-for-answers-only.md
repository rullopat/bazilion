---
"bazilion": minor
---

Added: **a connection can let an Agent only answer.** Between two Agents a connection was for any message or absent, so an Agent that was asked something could either not answer at all or write whenever it liked. In a Team set to **Connections only**, tick **… only answers …** under a connection in the Connections view (or `bazilion team policy allow <team> <from> <to> --answers-only`): that Agent then writes to the other only in reply to a message the other sent it, once for each message, and never first. The Agent that asks stays free to write. The Agent is told whom it can only answer, a refused message says why, and the map shows such a connection with an open arrowhead. It works towards other Teams too, and Team templates keep it. The connections you have are unchanged: each allows any message, as before.
