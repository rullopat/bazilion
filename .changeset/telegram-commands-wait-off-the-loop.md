---
"bazilion": patch
---

Fixed: **`/spawn`, `/spawn_team`, `/talk` and `/close` no longer hold up the bot while they wait for Telegram's pace.** Making or closing a topic waits for its place among what the bot sends to the group, one call a second and twenty a minute, and longer when Telegram asks for a pause. While one of these commands waited, the bot took no other message and no tap on **Approve**: a Team of eight spawned into a busy group kept everything else waiting for tens of seconds. The bot now goes on with the next message, and the command is answered when its turn comes. One that fails then says why in the chat, where it printed a line in the log and answered nothing: `/spawn` and `/spawn_team` whose topics could not be made say that the Agents are there, and how to give them a topic. One cut short because the bot was stopped prints nothing.
