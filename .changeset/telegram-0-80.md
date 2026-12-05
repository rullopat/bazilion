---
"bazilion": patch
---

Fixed: **a long reply in Telegram stays in one piece.** An Agent's reply too long for one Telegram message is sent in parts, and a file it delivered, a question, a screenshot or a verbose tool line that came right after could land between them. The parts of a reply now go out together and in order, before what the turn sent after it.

Fixed: **disconnecting Telegram, and stopping Bazilion, no longer wait for the bot.** Each stop waited for the bot's current request to Telegram to end, up to 25 seconds: **Disconnect Telegram** spun that long, every stop and update of Bazilion waited for it, and a new token or group started its bot that much later. The bot now stops at once; the messages Telegram had not yet handed over come again at the next start.

Fixed: **a slow attachment no longer holds up the whole Telegram group.** While a large voice note, video or file downloaded, the bot handled nothing else: button taps on approvals and questions, commands and messages in other topics waited, minutes on a slow line. A file now downloads while the bot goes on with the rest; only the messages sent after it in the same topic wait for it, so they still reach the queue in the order they were sent. A download that stops receiving bytes ends and the bot says so, however long one that keeps receiving takes; a download cut short by Bazilion stopping is taken up again at the next start.

Fixed: **the bot keeps to Telegram's pace, and no reply is dropped when Telegram asks it to slow down.** The bot posted up to five messages a second in a group where Telegram allows a bot 20 a minute, and verbose mode alone allowed 30 tool lines a minute per Agent. When Telegram refused a message for going too fast, everything else waited, and a second refusal dropped the message, even an Agent's reply. The bot now posts at most one message a second and 20 a minute in the group, waits as long as Telegram says when it asks, and then sends the message. Replies, questions, commands waiting for approval and files go ahead of verbose tool lines; the lines that wait meanwhile arrive together in one message instead of being dropped.
