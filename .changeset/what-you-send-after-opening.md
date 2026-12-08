---
"bazilion": patch
---

Fixed: **a message sent in the instant after opening something in the conversation could stay below the view.** What you open in a conversation (an Agent's steps, a summary, earlier messages) is left where you read it, and the page took the next change of the conversation's size for that. On a busy computer, a message sent before the page had drawn anything since was taken for part of it: your own message went below the view, with "1 new message" offered. What you send goes to the end, and you with it, whatever you opened just before; so does the round button.
