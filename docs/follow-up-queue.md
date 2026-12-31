# Follow-up queue

A message sent while an Agent is busy is not lost. While the Agent works on the conversation the
message is for, you can [tell it now](#tell-a-working-agent-now): it reads the message after the
step it is at and goes on with it in mind. Otherwise the message waits in the Agent's follow-up
queue and runs as its own turn when the Agent is free, oldest first, in the conversation it was
sent to. Follow-ups queued from the web or the CLI cannot ask questions, since nobody streams
their turn. A command or [MCP tool](mcp.md#tools-that-ask-first) that needs your approval waits
for you, as in a chat: on its card in the open conversation, in Attention and on your devices,
with `bazilion approval` in a terminal, and in the Agent's Telegram topic after half a minute. It
waits as long as it takes. Telegram follow-ups ask their questions, and the commands and tools
that need approval, in their topic.

## Tell a working Agent now

A turn can take a while, and what you think of meanwhile need not wait for its end: "use the
second file, not the first", "skip the tests for now".

- **Web:** while the Agent works on the conversation on screen, **Send** is **Tell now**, and
  Enter tells. The message shows at the end of the conversation, on every page that shows the
  turn, with a line under it: the Agent reads it after the step it is at. Once the Agent has
  it, it is a message of yours like any other, at the place where the Agent read it.
  **Queue follow-up**, beside **Tell now**, keeps what you typed for after the turn instead.
- **CLI:**

  ```sh
  bazilion agent tell <agent> --message 'Use the second file' [--file ./notes.txt] [--image ./chart.png]
  bazilion agent tell <agent> --message 'Skip the tests' --conversation <conversation-id>
  ```

  It answers `told: the Agent reads it after its current step`, or `no turn took it: queued as
  follow-up <id>`; `--json` prints the daemon's answer. Without `--conversation` it means the
  Agent's active conversation.

The step the Agent is at ends first: the reply it is writing, and every tool call that reply
made, a long command included. The message goes to the model with the next request, so nothing
is cut short. Files and pictures come with it as with any message of yours: pictures to the
model, other files saved where the Agent's tools open them, audio with its words when a
Transcription model is chosen.

Only a turn of the message's own conversation is told. While the Agent works in another
conversation (a schedule that was added in an earlier one, a request from another Agent),
**Send** is **Queue follow-up** as before, and `agent tell` queues the message, for the
conversation it names. So it is while the Agent is held without a turn that runs: one that a
stop of Bazilion cut short and that waits for your answer, a compaction, a
[summary made ahead of time](conversations.md#summaries-ahead-of-time). A message the
turn ends before it reads (it was writing its last words, or you stopped it) waits as a
follow-up in that conversation, and **Stop** pauses the queue for it, as it does for follow-ups
that wait. **Stop** ends the step the Agent is at too: what you told it while that step ran is
not read by the stopped turn. A helper is not told: it is not the Agent's turn. Messages sent in
a Telegram topic go to the queue.

## Web

While the Agent runs a turn of another conversation, **Send** is **Queue follow-up**; in the
conversation the turn is of, **Queue follow-up** is the second button. **Stop** appears while the
Agent runs a turn, whichever started it, and cancels that turn; while its conversation is being
summarized ahead of time, **Stop** ends the summary and pauses nothing. A turn started elsewhere
(Telegram, a schedule, another tab, a follow-up) shows as soon as it starts, and the page follows
it as it goes on ([conversations](conversations.md#a-reply-in-progress-on-every-device)); while
the live updates are down it shows within about ten seconds. If follow-ups are waiting, Stop
also pauses the queue, so they do not start right away; resume it when you want them to run.

The **Follow-ups** panel above the composer appears while follow-ups wait, run or have failed, and
while the queue is paused:

- **Edit** changes the text of a waiting follow-up (its attachments stay); **Remove** deletes one
  that is not running.
- **Pause queue** keeps waiting follow-ups from starting; **Resume queue** starts them again.
- When a follow-up finishes, the chat reloads to show its reply. **View conversation** opens the
  conversation it ran in.

The chat checks the queue when it opens, after each of its own turns, and whenever the live
updates say the Agent started or stopped working, its queue was paused or resumed, or the number
of waiting follow-ups changed. While the live updates are down it asks every 5 seconds while a
follow-up waits or another turn runs.

## CLI

```sh
bazilion queue list <agent>                     # waiting, running and failed, and turnActive
bazilion queue add <agent> --message 'Review the next section' [--file ./report.txt] [--image ./chart.png]
bazilion queue edit <agent> <item> --message 'Revised request'   # text only; attachments stay
bazilion queue rm <agent> <item>
bazilion queue pause <agent>
bazilion queue resume <agent>
bazilion agent cancel <agent>                   # Stop: pauses the queue when follow-ups wait
bazilion agent tell <agent> --message '…'       # now, when a turn of the conversation runs; else queued
```

## Telegram

Messages in a bound Agent topic go through the same queue; a message Telegram delivers twice is
queued once. `/queue` lists waiting messages, `/queue drop <n|all>` removes them, `/stop` cancels
the running turn (and pauses the queue when messages wait) and `/resume` resumes it. A queued
message that fails, is cancelled or is removed gets a short reply in the topic.

## Restarts and limits

- A follow-up whose turn was running when Bazilion stopped goes on by itself at the next start:
  the Agent is told that Bazilion was stopped and has started again, and to check what its
  unfinished step left before it carries on; the follow-up ends when that turn does
  ([agent engine](agent-engine.md#what-a-start-goes-on-with)). A follow-up from Telegram is
  answered in its topic as it would have been.
- A turn that already went on that way and is cut again before one of its own steps ended is
  not taken up a second time, since it may be what stops Bazilion: its follow-up is marked
  failed and not run again, and the Agent's queue is paused; **Attention** shows it until you
  resume.
- A follow-up that fails for any other reason (a refused key, a rate limit) is listed in
  **Attention** as a failed turn, with the failures of the same cause for that Agent
  ([Attention](attention-notifications.md)). **Try again** there puts it back in the queue, with
  its text and attachments (`bazilion attention retry <key>`); that, or removing it, takes it off.
- Restoring a backup behaves like a restart at the moment the backup was taken: follow-ups still
  waiting in the backup run again, even if they already ran after the backup was made. A turn
  that was running then is not gone on with, since a backup holds no work in progress
  ([backup](backup.md)): its follow-up is marked failed, and the queue paused.
- Up to 20 waiting or running follow-ups per Agent, 64 KiB of text and 16 attachments (25 MiB) each,
  and 256 MiB of follow-up attachments in total. Follow-ups that ran, failed or were cancelled count
  towards that total until they are deleted, seven days after they ended. A message told to a
  working Agent has a follow-up's limits for its text and attachments. One that its turn never
  read is queued when the turn ends, however full the queue is then: you were told it was
  taken, so it is kept. Until the Agent has read it, the running Bazilion holds it: a stop of
  Bazilion queues it like any other end of the turn, and a Bazilion that ends without stopping
  (a power cut, a kill) loses it.

## API

`POST /api/agents/:id/tell` takes `{message, attachments?, conversationId?}` and answers 200
`{told: true, id}` when the running turn of that conversation took it (the turn's `user_message`
event carries the id once the Agent has it), or 202 `{told: false, queued}` with the follow-up
it became, which is queued for the conversation the message names, or for the Agent's active one
when it names none. `GET /api/agents/:id/queue` lists the follow-ups with `paused` and
`turnActive`, and names the Agent's running turn (`turn`: its id, its conversation and when it
began), which is what a page joins. While the Agent is held by a summary made ahead of time it
says `summarizing: true` and names no turn.
