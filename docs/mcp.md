# Apps (MCP servers)

The apps your Agents work in (mail, calendars, notes, any server of the Model Context Protocol) are
on **Setup → Accounts and apps**, one line each with whether it works. Tools from Model Context
Protocol servers are offered to every Agent turn (chat, Telegram, schedules and inbox) as
`mcp__<server>__<tool>`. Servers are configured once for the whole installation. The daemon runs the
MCP client (Pi's `@earendil-works/pi-mcp`); workers call tools through it and never connect to a
server themselves.

## Tools found when needed

Since 0.66.0 an Agent is not given every MCP tool up front: its prompt lists each connection with
how many tools it has, and the Agent loads the tools a task needs with `tool_search`; they stay
loaded until the conversation is compacted. A search loads only the tools that fit in what the
conversation has left before it is compacted: a connection whose tools have very large schemas
can have one that does not fit, which a `codemode` script still calls. A script can call any of
them, loaded or not, and combine several calls in one step. So many connections, with many tools, no longer fill
the model's window before the conversation starts. See
[tool search and Code Mode](agent-engine.md#tool-search-and-code-mode).

## Common connections

**Add** on Setup → Accounts and apps (and `bazilion mcp presets`) lists four third-party servers for
the services a business Team works in. Each runs on this computer as a stdio server; connecting one
asks only for what it needs.

| Connection | Runs | Needs |
| --- | --- | --- |
| Microsoft 365 (Outlook mail and calendar, OneDrive, Excel; Teams and SharePoint with a work account) | `npx -y @softeria/ms-365-mcp-server` | Nothing to paste: **Sign in** on its page gives a link and a code |
| Google Workspace (Gmail, Calendar, Drive, Docs, Sheets) | `uvx workspace-mcp --tool-tier core` | `uv`, and an OAuth client of your own from Google Cloud |
| Slack (channels, threads, search; posting when allowed) | `npx -y slack-mcp-server@latest --transport stdio` | A user token (`xoxp-…`) |
| Notion (pages and databases shared with it) | `npx -y @notionhq/notion-mcp-server` | An internal integration secret (`ntn_…`); Notion no longer maintains this server |

```sh
bazilion mcp presets
bazilion mcp add notion --preset notion --env NOTION_TOKEN=ntn_…
bazilion mcp add outlook --preset microsoft365 --option org
```

They are other people's programs: each one's own guide (linked from the page and from
`mcp presets`) is the reference for what it can do.

## When an app is signed out

A server can run while its service has no sign-in for it: every call an Agent makes then fails.
Bazilion notices when an Agent uses the app and when its page is opened, never on a timer, and says
so: on its line and at the top of **Accounts and apps**, on Setup's tabs, and in
[Attention](attention-notifications.md). **Sign in** on its page (`bazilion mcp sign-in <server>`)
goes the server's own way:

- **A code** (Microsoft 365): open the page it gives and enter the code. Bazilion sees when it is
  done.
- **An address** (Google Workspace): give the address to sign in with (`--email`), and open the
  page. This server cannot say whether it is signed in, so tell Bazilion that you did (**I have
  signed in**, `bazilion mcp sign-in <server> --done`); if a call still asks for a sign-in, it shows
  as signed out again.
- **A link** a server prints while it connects (`mcp-remote`): open it.

An app that signs in with a key says to look at its **Keys and variables** instead. How an app was
is kept in memory: after a start, its first use says.

## Tools that ask first

A tool that sends or changes something outside asks you before each call, as a risky shell command
does: the conversation shows what it is about to do, with **Allow once**, **Deny** and **Always
allow this tool**; it is posted in the Agent's [Telegram](telegram.md) topic too (at once when the
turn answers a message from that topic, after 30 seconds otherwise), and it is listed in Attention;
a terminal chat asks on stdin, and `bazilion approval list` and `allow` or `deny` answer it from
any terminal. A follow-up you queued waits for you the same way. It waits as long as it takes,
and through a restart or an update of Bazilion too
([coding environments](coding-environments.md#dangerous-command-approval)). In a turn nobody
can answer (a schedule, a teammate's message) it is refused, so nothing goes out unseen, and the
Agent is told to ask you in a conversation. The daemon holds the call, so the Agent's MCP tool cannot
skip it; an approval given after the turn or its worker has ended sends nothing by itself: a
call allowed after a restart is made again by the turn that goes on, which is not asked a
second time. This is separate
from `BAZILION_BASH_APPROVAL`, which only concerns shell commands.

**Always allow this tool** (on the card; `a` in a terminal chat; `bazilion approval allow <id>
--always`; **Always allow …** on Telegram) allows the call, and the tool asks no more, for every
Agent, from its next call on, in the same turn too. It is the same choice as unticking the tool
under **Tools** on the app's page, where you tick it again to have it ask.

By default a tool asks when its name says it sends, posts, replies, shares, creates, updates,
modifies, moves, renames, deletes, uploads, writes, adds or marks something (`send-mail`,
`conversations_add_message`, `API-patch-page`, `modify_sheet_values`), or that it runs,
executes, evaluates, deploys, pushes, commits, forks, applies, replaces, drops, submits,
finalizes, pays, buys, trades, swaps, orders, books, charges, refunds, approves, closes,
comments, clicks, types, fills, navigates, handles a dialog, starts, stops, kills, restarts,
revokes, follows, stars, likes or tweets (`execute_sql`, `push_files`, `close_issue`,
`browser_click`, `browser_evaluate`, `browser_navigate`, `place_order`). A name joined by `and`
is two names, and asks when either does (`find_and_replace`, `query_and_execute`). A search sent
as a POST (`API-post-search`) does not ask, and neither do the words that also name things
(run, type, order, comment, close, …) where they name a thing rather than say what the tool
does: after a word that reads (`get_type`, `get_run_logs`, `list_order_items`) or before one
that ends the name (`order_get`). The rule reads names only: a tool that changes something under
a name like `get-…` is not caught, so look at the list under **Tools**. There, tick or
untick single tools: your choices are kept, and every other tool, one the server adds later too,
still follows the rule. **Back to the default** forgets your choices. From the CLI:
`bazilion mcp set <server-id> --ask run-query --skip mark_as_read`, or `--ask default`.

## Configure

On the web, **Add**, **Another app** connects one by its command or its address. Its page shows how
it is, and changes its name, its command or address, its variables and which tools ask first, turns
it off, and deletes it. From the CLI:

```sh
bazilion mcp add files --command npx --arg -y --arg @modelcontextprotocol/server-filesystem --arg /my/project
bazilion mcp add docs --transport http --url https://mcp.example.com/mcp --ask-token
bazilion mcp add notes --command npx --arg -y --arg some-server --env SOME_TOKEN   # asks for its value
bazilion mcp set notes --env SOME_TOKEN --unset-env OLD_NAME
bazilion mcp set notes --name papers     # or --command, --arg, --url, --ask-token
bazilion mcp sign-in outlook       # the page to open, and its code
bazilion mcp list
bazilion mcp show notes            # --json for everything
bazilion mcp test notes            # connect afresh, say how it is and list the tools
bazilion mcp disable notes         # or enable
bazilion mcp rm notes              # asks first (--yes to skip)
```

Commands take a server's name or its id. `--arg` passes one argument as it is, spaces included, and
is repeated in order. `--env NAME` without a value and `--ask-token` ask for the value without
showing it, so that a key is not on the command line. `mcp test` exits with 1 when the server fails
or is signed out. The HTTP API is `/api/mcp-servers[/:id[/check|/test|/sign-in]]`, where `:id` may
also be the name. A server name may use letters, digits and `_`.

- **stdio** servers run as daemon child processes, each in its own process group. Their
  environment is the daemon's, with the provider keys and secrets saved under Setup, but
  never Bazilion's own credentials (the ChatGPT sign-in, MCP bearer tokens, the Telegram bot token,
  the bootstrap or CLI token), plus the server's own variables. Those (a token, a client id) are
  stored encrypted, shown by name only (**Keys and variables** on its page changes them), and put in
  that server's environment alone, never in another server's or an Agent's. With host execution
  an Agent's shell still runs as your user and can read what your user can, other processes'
  environments included; the Docker sandbox ([coding environments](coding-environments.md)) keeps
  it out. They are trusted local programs. An http server takes a bearer token, not variables.
- **http** servers use Streamable HTTP. The bearer token is stored encrypted and never shown
  again; redirects are refused so the token cannot follow one. A token given with `--token` can
  land in your shell history: use the web page when that matters.

## How connections behave

- A server is started on first use and shared by all turns; one that fails to start, or does not
  list its tools within 10 seconds, is skipped for that turn with a warning in the daemon log, and
  its page and `bazilion mcp test` show why.
- A connection unused for 15 minutes is closed, and so is one whose server is edited, disabled,
  removed or tested; the next use starts it again. A stdio server keeps the environment it was
  started with until then.
- A stdio server that exits is closed with the rest of its process group and started again on
  next use. An HTTP server that restarted and lost the session is reconnected on next use; the
  call that found the session gone fails once and is not replayed. A server that changes its tool
  list is listed again on the next turn.
- A server that speaks only MCP's stateless revision (2026-07-28) refuses the usual handshake; it
  is then asked what it offers and spoken to on that revision, with no session to lose. One whose
  tool list can change is listed again at every turn.
- Disabling or removing a server stops running turns from calling it.
- A tool error is returned to the Agent with the server's own message; the connection stays open.
  Calls are never retried, except one a stateless HTTP server refused before running it (its
  headers did not match), which Pi sends once more.
- Files in a tool's result: pictures reach the model as pictures, and text files (text, JSON,
  XML) as text. Other files, such as a PDF or an archive, are saved with the Agent's uploads under
  `mcp/`, named by the server and the file's contents (the same file is saved once), and the Agent
  is told the path (`/inputs/mcp/…` in Docker mode), which `deliver_file` sends you. A link to a
  resource is described with its name, type and size; the Agent cannot read MCP resources itself
  (see Limits).
- If two servers produce the same tool name, the first server's tool is kept. Tool names that a
  model API would reject (other characters than letters, digits, `_` and `-`, or longer than 64
  characters with the prefix) are skipped: the app's page and `mcp test` say how many and which. A
  shorter name for the app keeps those that were too long.

## Limits

- 60 seconds per request. stdio messages and streamed (SSE) HTTP events are limited to 8 MiB each;
  a plain JSON HTTP response has no size limit.
- Tools only: no MCP resources, prompts, sampling or automatic OAuth sign-in, so a server whose
  only sign-in is a browser OAuth flow on a remote endpoint (Notion's remote server) cannot be
  connected.
- Closing a stdio server ends its process group; a descendant that moved to another session or
  process group is not tracked.
- A stdio server of the stateless revision that stops answering once it has refused the handshake
  (some exit) fails to start.
