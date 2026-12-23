# Team Policy

Team Policy decides which Agent may send a message to which other Agent. It never limits you:
you can always chat with every Agent, and every Agent can always reach you through chat,
Telegram, Results, questions and notifications.

## Model

- **Agent templates** are what Agents are made from.
- **Teams** own a workspace, their notes about you, shared memory, their members and their policy.
  Every Agent belongs to exactly one Team.
- **Team templates** are reusable rosters: one slot (Agent template and Agent name) per Agent, plus allow
  edges between slots and a policy mode. Spawning a template creates the Agents and their edges.

A Team's policy is a **mode** plus directed **allow edges**. An edge endpoint is a member Agent or
`outside`, which stands for every Agent in other Teams. An edge allows any message, or
[answers only](#answers-only). The web names the modes by what they do:
**Everyone** (`open`: everyone can message everyone) and **Connections only** (`restricted`: only
along connections).

| Message | Allowed when |
| --- | --- |
| Between members of an **open** Team (the default) | always; in answer only where an edge `sender -> recipient` is for answers only |
| Between members of a **restricted** Team | an edge `sender -> recipient` exists |
| From a member of Team A to a member of Team B | Team A has `sender -> outside` and Team B has `outside -> recipient`, whatever the modes |

Every turn's system prompt lists the Agent's teammates by name and id, says which of them policy
lets it message and which it can only answer, and names the Agents of other Teams it may reach,
so you never pass ids around.
When you ask an Agent for teammates it adds them with `agent_create` (see
[the agent engine](agent-engine.md#5-tools)); in a restricted Team each is connected with its
creator both ways, and other connections stay yours to make.

A denied message is an error returned to the `send_message` tool or the HTTP request, with the
reason, and a `team_policy_denied` line in the daemon log. Nothing is stored and nothing is queued.
An Agent that moves to another Team loses its edges and joins the new Team with none; in a restricted
Team a new member starts isolated until you add edges. Edits take effect immediately and the last
write wins. Edges for any message between members of an open Team are kept but unused: the
Connections panel says how many are saved, and they apply once the Team is restricted. Drawing a
connection between two teammates of an open Team asks first whether to switch the Team to
**Connections only**, since the connection would otherwise change nothing; a connection to or
from `outside` needs no switch, and neither does one for answers only.

## Answers only

A connection can let its sender **only answer**: one Agent asks, the other answers and never
writes first. It holds in both modes. In a Team where everyone can message everyone, tick it for
the Agent that should only answer; in a Team set to Connections only, connect the one that asks
to the other for any message, and the other back for answers only.

- **An answer is the reply to a message.** The Agent names the message it answers (`reply_to`),
  which must be one the other Agent sent it. A message that names none is refused with the
  latest message that waits for an answer; one that names another message is refused too.
- **Each message is answered once.** A second answer to the same message is refused: the Agent
  writes again when the other next writes to it. What it needs meanwhile it asks in its answer,
  or tells you. An answer it gave some other Agent does not count, and neither does Bazilion's
  word that its turn on the message failed: it still answers once the message is tried again.
- **Only what was sent since counts.** What the other Agent sent before the connection became
  one for answers only is not there to answer, so the rule starts clean in a Team with a past.
  Saving the Team's connections again keeps that moment; making the connection one for any
  message and one for answers only again starts anew.
- **A message that asked for no reply is none to answer** (`reply: false`, below).
- **Whoever asks stays free.** The Agent that asks writes whenever it wants, also in reply to an
  answer, and each of its messages can be answered in turn.
- **Between Teams** either side decides: an Agent only answers the Agents of other Teams when its
  own Team's edge to `outside` says so, or when the other Team's edge from `outside` does.
- **Both Agents know.** The one that only answers has the Agents it can only answer listed apart
  in its instructions, with how an answer is sent, and is told when a message wakes it that its
  reply is the one message it has, to be sent with the result. The one that asks sees the other
  marked "can only answer you".

Without a way for the other Agent to write first there is nothing to answer, which the
Connections view says. A message that was never answered can be answered at any later time. A
connection saved before 0.84.0 allows any message, as it did.

## Exchanges between Agents

A message an Agent sends in a turn someone started (you, a schedule) opens an exchange; every
message sent in a turn that messages woke continues the exchange of the latest of them. An
exchange has no length limit: it lasts as long as its Agents have work to hand each other.

- **The Agents see it.** A woken Agent reads the exchange so far after its new messages: how it
  began, and the latest messages. It is told to keep it going only while that moves the first
  request forward, and otherwise to stop writing and tell you where it stands.
- **Going round in circles is refused.** A message its sender already sent the same Agent in the
  exchange (the same words, whatever the case, punctuation and spacing) is not delivered. The
  sender is told so, and to say where the work stands; Attention shows it, and the Agents'
  mailboxes list it under **Stopped exchanges**. The rest of the exchange goes on.
- **You can stop it.** While an exchange goes on, the Connections tab shows it under **Going on
  now**: its Agents, each message still open in it (a request waiting for its recipient or being
  worked on, an answer waiting), how many messages since when, what the turns it woke used, and
  **Stop**. Stopping it stops the turns it woke, marks its open messages stopped, which nobody
  reads then, and refuses any further message in it.

A message can ask for **no reply**: the sender sets `reply: false` when the recipient should have
it now with nothing to answer, such as something you asked to be passed on while you write to that
Agent yourself. It wakes the recipient, which is told that no reply is asked; a reply sent anyway
starts no turn of its sender's and comes with its next one, and the sender cannot wait for one.

A message can also be **quiet**: the sender sets `wake: false` when it can wait. It starts no
turn; the recipient's next turn, whatever starts it, is given it in full, and it is read once that
turn has run (a turn that fails gives it to the next one). Until then the Connections tab shows it
with the others. An Agent that asked several teammates can wait for all their replies at once,
taking each as it comes.

This is separate from policy, which says who may message whom.

## Surfaces

| Task | CLI | Web |
| --- | --- | --- |
| Show a Team's policy | `bazilion team policy show <team>` | **Connections** in the side panel |
| Open or restrict a Team | `bazilion team policy mode <team> open\|restricted` | **Who can message whom** in the Connections view: Everyone or Connections only |
| Add or remove an edge | `bazilion team policy allow\|deny <team> <from> <to>` | Connections view: the map or the table |
| Let an Agent only answer | `bazilion team policy allow <team> <from> <to> --answers-only` (`--no-answers-only`: any message again; with neither, an edge there is stays as it is) | Connections view: select the pair or the Agent, then tick **… only answers …** under its connection |
| See what Agents said to each other | `bazilion team messages <team>` | Connections: recent messages |
| See and stop the exchanges going on | `bazilion team exchange list <team>`, `bazilion team exchange stop <exchange>` | Connections: **Going on now** |
| See the exchanges that stopped | `bazilion inbox stopped <agent>` | An Agent's mailbox: **Stopped exchanges** |
| Manage templates | `bazilion team-template list\|show\|create\|export\|import\|rm` | Manage → Team templates; **Export** in a template's menu, **Import…** at the top |
| Use a template for a Team | `bazilion team-template spawn <template> <team> [--name <name>]` | **Use** on Team templates, or **Use this template** on its page |
| Save a Team as a template, with a new Agent template for the Agents named | `bazilion team-template save <team> <template> [--new <agent>[=<id>],…]` | Team tab → Settings → **Save as a template…**, choosing **A new template made from** an Agent |

On the map every Agent is a node with what it is doing, and every pair that is connected or that
talked is one line: an arrowhead for each allowed direction (a full one for any message, an open
one for answers only), a dashed line for a pair that only talked (an open Team), and the number of
recent messages on it. Drag from one Agent to another to connect them; select an Agent or a line
to switch each direction, to make it one for answers only, and to read their messages. In the
table a cell switches its connection, shows an arrow turning back where it is for answers only,
and selects its pair. Changes apply when you press **Save**. Where you drag the nodes is
remembered in the browser. `bazilion team policy show` says of each edge what it may send.

HTTP: `GET` and `PATCH /api/teams/:id/policy`, `POST /api/teams/:id/policy/save-as-template`
(`newTemplates`: a new Agent template, as `POST /api/profiles` takes one, for each Agent whose
slot names it, made with the Team template or not at all),
`GET /api/teams/:id/messages`, `GET /api/teams/:id/exchanges`, `POST /api/exchanges/:id/stop`,
and `/api/team-templates` (`GET`, `POST`, `PUT /:id`,
`DELETE /:id`, `POST /:id/spawn`).

In a template, edges name slots by position (`0` is the first slot) or `outside`, and one for
answers only says `"answersOnly": true`, in the API and in an exported file. Spawning into a
new Team names it as you say (`--name`, `teamName`; its ID when you say nothing, numbered when
another Team is called that) and copies the
template's USER.md (as the Team's notes about you), its mode and whether it
reads [About you](about-you.md); spawning into an existing Team adds the Agents and
their edges and keeps the Team's name and mode (a name given for it is refused).
