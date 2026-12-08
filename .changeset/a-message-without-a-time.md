---
"bazilion": patch
---

Fixed: **an old conversation whose last message was saved without a time no longer comes back whole after your next message.** A page tells the daemon which messages it has by how many they are and when the last was written, and is then sent only what follows. For a message saved without a time it said nothing, and was sent the whole conversation at the end of the turn: every earlier part drawn at once, until the page was reloaded. It now says that it holds a part, and is given the conversation as it opens.
