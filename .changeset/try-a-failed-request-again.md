---
"bazilion": patch
---

A request between Agents whose turn failed can be tried again. The failure in the conversation the request opened offers **Try again** in place of sending a message you never sent; so does a failed message in the recipient's Mailbox, and `bazilion inbox retry <message-id>` in the CLI. The request waits again as if it had just come, and its recipient takes it in that same conversation, where the steps of the failed turn are. Attention's item for the failed turn leads to the Mailbox and leaves once the request is tried again. The sender is no longer told to send it again itself, and Bazilion's word that it failed goes with the retry while the sender has not read it. On a connection for answers only, that word no longer counts as the recipient's one answer, so its answer still goes through once the request is tried again.

Attention items offer **Try again** too (`bazilion attention retry <key>`): a failed follow-up goes back in its queue with its text and attachments, the messages of a failed turn for new mail wait for their Agent again, and a schedule's failed run runs once more now in its conversation; an item of several failures of one cause tries them all again. A queue paused by a restart has **Resume queue** on its item.
