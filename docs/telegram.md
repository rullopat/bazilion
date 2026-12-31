# Telegram

Talk to your Agents from Telegram. One bot long-polls one private forum supergroup: the
**⚙ bazilion** service topic takes commands, and every Agent gets its own topic where messages
become Agent turns and the replies come back. The daemon does not need to be reachable from the
internet.

## Set up

1. Create a bot with BotFather (`/newbot`). Turn Privacy Mode off: `/mybots` → your bot →
   **Bot Settings → Group Privacy → Turn off**.
2. Create a supergroup, enable **Topics** in its settings, add the bot and make it an admin with
   the **Manage topics** permission.
3. Save the bot token and the supergroup chat id (`-100…`) on the **Bot** card under
   **Setup → You and your devices**, **Telegram**, or with
   `bazilion telegram config set --chat <id>`, which asks for the token without showing it
   (`--token <token>` gives it on the command line). The two are saved together; a
   stored token is shown as saved, never in full, so a new group needs the token again. In the
   daemon's environment they are `BAZILION_TELEGRAM_BOT_TOKEN` and `BAZILION_TELEGRAM_CHAT_ID`.
4. Run the setup checks: **Run preflight** on the web page, or `bazilion telegram health`. The bot
   starts by itself, creates the service topic and pins an Agent directory there.
5. Pair yourself as the owner: **Generate pairing code** on the web page or
   `bazilion telegram pairing create`, then send `/pair <code>` in the service topic within ten
   minutes. Until then the bot answers nobody.

Each card on the page says how things stand: the **Bot** card whether the bot runs, the others
what the last preflight found, whether an owner is paired, and how many people are allowed.
`bazilion telegram bot status` shows the polling state; **Restart bot** on the web page or
`bazilion telegram bot restart` restarts it. Disconnecting (**Disconnect Telegram**, or
`bazilion telegram config clear`) stops the bot at once, with everything it was still to send.
When Bazilion itself stops (an update, a restart), what the bot was still to send goes out while
it stops. Saving a new token or group starts pairing over: the owner and the allowed users are
forgotten. When Telegram migrates the group to a new chat id, **Reconnect** on the web page and
`bazilion telegram reconnect` switch to it.

While Telegram cannot be reached (the network is down, or Telegram is), the bot asks again every
few seconds and carries on where it left off once Telegram answers: Telegram keeps the messages
sent meanwhile for a day. Bazilion's log says why once, again only if the reason changes (such as
`getaddrinfo ENOTFOUND api.telegram.org` for no network, or `Telegram answered 502: Bad Gateway`),
and how long it lasted when updates come again.

## Who can use the bot

The paired owner, plus the people the owner adds: `/allow <user id>` in Telegram, the **Allowed
users** card on the web page, or `bazilion telegram allow <user id>`. Someone who is not on the list gets a
reply with their user id to pass on. `/deny`, `/allowed` and `bazilion telegram deny|allowed`
manage the list. Everyone on the list can chat with Agents, answer their questions and run the
commands; only the owner can `/allow` and `/deny` and decide on a command waiting for approval. Removing someone also cancels the messages they
still have waiting in a queue; resetting the pairing or clearing the credentials does so for
everyone. Anyone else in the group can still read the topics, so keep the group to people you
trust. Messages from other bots and from anonymous admins are ignored.

Everyone on the list drives Agents with your rights: with `BAZILION_BASH_SANDBOX=off` their
messages can run commands on the host as the daemon's user. Set it to `docker`, and
`BAZILION_BASH_APPROVAL=ask` so that a flagged command waits for you to allow it in its topic
(with `review`, the review model may still allow one), before you allow anyone else
([coding environments](coding-environments.md), [security](security.md)).

## Service topic commands

- `/talk <agent>` opens (or creates) an Agent's topic; use `<team>/<agent>` when names clash.
- `/spawn` creates an Agent from an Agent template (interactive, or
  `/spawn <template> [name] [in <team>]`).
- `/spawn_team <template> [in <team>]` spawns a Team Template.
- `/list`, `/teams`, `/health`, `/whoami`, `/help`.

`bazilion telegram bind <agent>`, `unbind <agent>` and `list` do the binding from the CLI.

## In an Agent topic

Plain messages, photos, voice notes and files go to the Agent's follow-up queue and run one turn
at a time, in the Agent's active conversation ([below](#one-topic-many-conversations)); a 👀
reaction shows the message was received. Photos reach the model as images; other
files are saved for the Agent to read (up to 20 MB), a PDF with `pdf_read`. A voice note or audio
file is transcribed before the turn when a model is chosen under **Transcription** on
**Setup → What Agents can do**: the turn's message carries its words and the file's path
([speech](speech.md#transcription)). Without one the Agent gets the file alone. With a **Speech**
model chosen too, a voice note is answered by a voice note after the text
([speech](speech.md#speech)). If a queued message fails, is cancelled or is removed, the bot
replies to it. A file downloads while the bot goes on with everything else; only the messages you
send after it in the same topic wait for it, so they reach the queue in the order you sent them. A
download stops when Telegram has sent nothing for half a minute, and the bot says so; one that the
bot stopping cuts short is taken up again when it starts.

- `/queue` lists waiting messages; `/queue drop <n|all>` removes them. A message sent while the
  Agent works waits there for the turn to end: telling a working Agent at once is done on the
  web or with `bazilion agent tell`
  ([follow-up queue](follow-up-queue.md#tell-a-working-agent-now)).
- `/stop` cancels the running turn and, when messages are waiting, pauses the queue; `/resume`
  continues it.
- A message whose turn a stop of Bazilion cut short is gone on with when Bazilion has started
  again, and answered in the topic.
- `/close` closes the topic, `/rebind <agent>` points it at another Agent, `/unbind` detaches it.

Replies, errors, images and delivered files are mirrored into the topic: a video plays, speech is
a voice note, a song is in the player, anything else is a document, up to the 50 MB a bot may
send. A progress card of the Agent's (`progress`) is one message, edited as its steps move on. An Agent's mirror mode
(`bazilion agent edit <id> --mirror minimal|verbose`, or **Telegram** in the Agent's side panel)
adds short tool-call lines in verbose mode.

The bot posts at the pace Telegram allows a bot in a group: one message a second, and no more than
20 a minute; the answers to commands, new topics and 👀 reactions count in it too. A long reply's
parts go out together and in order, before what the turn sent after it. Replies, questions,
commands waiting for approval, files and the answers to commands go ahead of verbose tool lines
and reactions; the lines that wait meanwhile arrive together in one message. When Telegram asks
the bot to slow down, it waits as long as Telegram says and sends the message then: nothing is
dropped. A command that makes or closes a topic (`/spawn`, `/spawn_team`, `/talk`, `/close`)
waits for its place at that pace too, and is answered when it comes: the bot goes on taking your
other messages and taps meanwhile. One that fails then says why in the chat; when only the
topic of a new Agent could not be made, it says that the Agent is there, and `/talk` makes the
topic later.

When an Agent asks questions (see [questions](questions.md)), each appears in its topic with one
button per choice and **Skip**; a question that allows several choices is answered by replying
with their numbers. Tap a button, or reply to the question's message with your own answer. When
it asks you to do something, the message has **Done** and **Can't**. Cards can be answered on the
web or in the CLI just as well; the first answer wins.

A command (see [coding environments](coding-environments.md#dangerous-command-approval)) or an
[MCP tool](mcp.md#tools-that-ask-first) call that needs your approval is posted in the topic, with
**Allow once** and **Deny**: at once when the turn answers a message from the topic, and after
half a minute when it waits in a chat on the web or in a terminal. A single simple command also
has **Always**, which keeps a rule for its beginning (`git push`), and an MCP tool **Always allow
…**, after which the tool asks no more, for every Agent. Only the paired owner can use them. Once
it is decided, here or on the web, or its turn ends, the message says how. It waits as long as
it takes. When Bazilion stops meanwhile, the message says that Bazilion was stopped before an
answer, and the request is posted in the topic again once Bazilion has started, to be answered
there as before ([questions](questions.md#through-a-restart)).

Topic names follow the Team (`bazilion team topic-format set <team> '<template>'`, or the Team
tab's Settings): without a template of its own, a topic is the Agent's name in the Default Team
and `<team id> › <Agent name>` in any other, which the empty field shows. One made with
`{team.name}` changes when the Team is renamed. Topic
icons follow the Agent template or the Agent's `--topic-icon`. On iOS, topic links open the topic list
rather than the topic.

Telegram can also post new Attention items to the service topic; see
[attention notifications](attention-notifications.md).

## One topic, many conversations

An Agent has one topic, and [conversations](conversations.md) of its own. The topic follows the
Agent's active conversation, the one last picked or started on the web or in the CLI:

- What you write in the topic goes to the active conversation. Start or pick another one on the
  web, and your next message in the topic goes there: the Agent answers from that conversation's
  history, not from what was said in the topic before. Refer to it, and the Agent finds it with
  `recall`.
- The topic shows the Agent's replies from every conversation, one after the other, without
  saying which one each comes from: the web chat, a schedule that runs in a conversation of its
  own, a reply from another Agent handled where its question was asked.
- Conversations cannot be started or picked from Telegram, and the topic's history stays as it
  is when the active conversation changes.
