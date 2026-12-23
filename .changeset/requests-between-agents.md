---
"bazilion": minor
---

Requests between Agents are tracked from start to end. Each message says where it is: waiting, being worked on, answered, read, failed, withdrawn or stopped. **Mailbox**, `bazilion inbox list` and `inbox show` show it.

- A request opens a conversation of its own on the Agent that gets it, titled after its sender and its first line ("From Ada: …"). The rest of that exchange goes there too, and the conversation you have open stays as it is. The conversation menu marks these conversations. A reply is still read where its question was asked.
- When the turn working on a request fails, its sender is told why, in the conversation it asked from. A request being worked on when Bazilion stops is waiting again at the next start.
- `wait_for_reply` returns as soon as something changes: an answer, a failure, a new state. It waits as long as the turn lasts, or `timeout_ms` when one is given.
- The new `withdraw_message` takes a message back. One still waiting is never delivered. When a turn was started for it, that turn is stopped.
- `send_message` takes `files`. The Agent that gets the message gets copies in its own folder (`uploads/messages/<message-id>/`), and `inbox show` lists them. `send_message` also says whether the recipient reads the message now or is busy.
- A quiet message (`wake: false`) is never part of a wake. The Agent reads it at its next turn and is never told to answer it.
- **Going on now** under Connections, and `bazilion team exchange list`, show each message still open in an exchange: a request waiting or being worked on, an answer waiting.
- An Agent that sends the same message again in an exchange is refused and told so, as before. The guide used to say this stopped the exchange; it goes on.
- At the first start, each message keeps its record and gets the state it shows: waiting when unread; answered when a reply was sent; stopped when its exchange was stopped; read otherwise.
