# Attention and notifications

**Attention** lists what needs you. First what an Agent is waiting on right now: a
[question](questions.md) it asked (`agent_question`) and a command or an [MCP tool
call](mcp.md#tools-that-ask-first) it wants approved (`command_approval`), the one that has
waited longest first, since each waits until you answer; and an
[app](mcp.md#when-an-app-is-signed-out) that is signed
out (`app_signed_out`), until it is signed in again. Then schedule failures, exchanges between
Agents that stopped, queues paused by a daemon restart, and failed background turns
(`turn_failure`): the page and Telegram's in Setup call each kind by these names.

It is the **Attention** page of the web UI, which says how much is open, filters by state, kind
and severity, links each item to where it is dealt with (**Answer** and **Decide** open the
Agent's conversation) and keeps itself current; and `bazilion attention list|summary`. The top
bar's **Attention** shows how many items are open and stays current on every page, and the
browser tab counts the ones waiting for you. Failures and stopped exchanges can be acknowledged
(`bazilion attention acknowledge <key>`, or `acknowledge-all`, which asks first); questions,
commands and interrupted follow-ups leave the list when you act on them, and a question or a
command also leaves it when its turn is stopped.

What failed can be tried again from its item, once what failed is set right (another model, a key,
a server back up): **Try again** (**Try all 3 again** for an item of several) gives a failed
follow-up its place in the queue again, with its text and attachments, gives the messages a turn
for new mail was given back to their Agent ([messages](schedules-and-messages.md#messages-between-agents)),
runs a schedule's failed run once more now, in its conversation, and gives a turn for an update
(a job that ended, a picture that is ready) its updates again. The item leaves; a failure that
follows is a new one. A turn for an update that failed before the daemon last started keeps
nothing to give again, a schedule that is off or has a run waiting is not run again, and an
exchange you stopped is not tried again: those items have no **Try again**. A queue paused by a
restart has **Resume queue**. From the CLI, `bazilion attention retry <key>`; `bazilion attention
list --json` says how many turns each item would try again (`retry`).

The kinds, as `bazilion attention list --kind` and `telegram notices set --kinds` take them:
`agent_question` and `command_approval` (an Agent waits for you), `turn_failure`,
`schedule_failure`, `exchange_stopped` (an exchange between Agents stopped, because one repeated a
message or because you stopped it) and `queue_interrupted`.

Questions and commands wait as long as it takes, and are kept in the home meanwhile: a restart
or an update loses none, and they are listed again once Bazilion has started
([questions](questions.md#through-a-restart)). They are never acknowledged and never sent as
Attention notifications. They reach you
in other ways: every question is posted in the Agent's Telegram topic, and so is a command or
tool call waiting for approval, at once when the turn answers a message there and after half a
minute otherwise (see [questions](questions.md) and [coding environments](coding-environments.md)), and your devices are notified while no Bazilion
page has the focus, also while it is closed ([phone and tablet](phone.md#notifications)).

## Failed background turns

A turn nobody was watching can fail where you would not see it: a follow-up (sent from the web, a
terminal or Telegram) or a turn an Agent ran for new mail. Attention lists them as one item per
Agent and cause, so a refused key or a rate limit is one line however many turns it stopped: "3
background turns failed", what the provider said, and how many of each there were. The cause is
the provider's kind of failure (credentials, a limit, an unreachable server, a missing model) or,
for anything else, the same message.

A turn you stopped, or an Agent archived meanwhile, is cancelled, not failed. **Acknowledge** sets
it aside; a later failure of the same cause opens it again, counting only what came after (a
wake-up that cannot start and is tried again is the same failure). Retrying or removing the failed follow-ups takes them off.
A follow-up whose turn a restart cut short goes on by itself
([follow-up queue](follow-up-queue.md#restarts-and-limits)); one that is not taken up again is
the paused queue's item instead. Turns for new mail are kept in the
daemon's memory: a restart forgets them, and one that could not start at all leaves once it
starts. One for a request that failed leads to the Agent's Mailbox, where **Try again** gives the
request to it once more ([messages](schedules-and-messages.md#messages-between-agents)), and
leaves when it is tried again; the message stays failed in the Mailbox after a restart. A schedule's failed run is a schedule failure instead.

## Telegram notifications

Bazilion can post new Attention items to the [Telegram](telegram.md) bot's service topic, so they
reach your phone. This is off by default. Each new open item of a selected kind is sent once, with
its title, Agent and Team. When Bazilion has an address for other devices
([private gateway](private-gateway.md)) the notice links to the item; otherwise open **Attention**
in the web UI. A notice resolves nothing.

A choice of kinds saved before 0.56.0 does not include failed turns: tick them to be told.

### Configure

On the web: **Attention notifications** on **Setup → You and your devices**, **Telegram**. Switch
it on, pick the kinds, optionally set quiet hours, and save. From the CLI:

```sh
bazilion telegram notices show
bazilion telegram notices set --enable
bazilion telegram notices set --kinds turn_failure,schedule_failure
bazilion telegram notices set --quiet-start 22:00 --quiet-end 07:00 --timezone Europe/Warsaw
bazilion telegram notices set --clear-quiet-hours
bazilion telegram notices set --disable
```

### How sending works

- Items that were already open when you switch notifications on are not sent; only items that
  open or change afterwards are.
- During quiet hours (start inclusive, end exclusive, in the given IANA timezone; overnight
  windows work) nothing is sent; waiting notices go out when quiet hours end.
- The daemon checks every 30 seconds and sends at most 10 notices per check. Nothing is sent while
  the bot is stopped. A notice that fails to send is tried again on the next check.
- An item that is resolved and later opens again is sent again. A notice cut off by a daemon
  restart can arrive twice, and restoring a backup repeats notices sent after the backup was taken
  for items that are still open.
