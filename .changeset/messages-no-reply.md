---
"bazilion": patch
---

Fixed: **a message passed on without asking for an answer is read**. Asked to pass something on to a teammate without asking it to answer, an Agent had only `wake: false`, which also meant "do not deliver it now": the message waited for the teammate's next turn, which then said only that something was in its inbox, so it could stay unread for good.

- `send_message` takes `reply: false`: the teammate reads the message now, and its wake marks it "no reply asked". An answer sent anyway starts no turn of the sender's and comes with its next one, and `wait_for_reply` says no answer will come instead of waiting.
- A message sent with `wake: false` now comes in full with the recipient's next turn, whatever starts it, and is read once that turn has run.
- What `send_message` answers says what happens to the message (read now, waiting for the next turn, no reply asked), so the Agent can tell you.
