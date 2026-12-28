# Security: what Bazilion protects, and what it does not

Bazilion is for one person, on a computer that person trusts. It keeps other people out. It does
not stand between you and your own Agents: an Agent acts with what you let it reach, and what it
reads (a web page, a file, a message) can steer it. The one setting that decides most of this is
where commands run, which a new installation is asked on its first-run page.

## Who can reach Bazilion

- **The daemon and the web UI listen on this computer only** (`127.0.0.1:22946` and `:22945`). They
  can be told to listen elsewhere (`BAZILION_DAEMON_HOST`, `bazilion dashboard --host` and
  `--daemon-host`); Bazilion warns and goes on, so do not: a token would be all that stands between
  your network and your Agents. From another device, use the [private gateway](private-gateway.md)
  (Tailscale Serve): the web UI then answers for that one HTTPS host as well as for this computer,
  takes nothing a gateway passed on for this computer, and answers nothing that came in through
  Tailscale Funnel, from the internet.
- **Everything needs a token**, except signing in, a bare `/api/health`, and the question
  whether a host is the address for other devices (yes or no). A token is 24 random
  bytes, stored as a hash. A browser trades it for a session cookie (HttpOnly, SameSite=Strict)
  with a CSRF token; a session ends after 30 days without use, or with its token, and a browser
  that signs in again ends the one it had. A sign-in link (`bazilion open`) works once, for two
  minutes. It is handed to your browser without being the argument of a command, which every
  user of the computer could read: on a Mac the system is told to open it; on Linux the browser
  is started with a local address that gives the link once, and only to a connection the
  kernel says is yours (a program of yours that connects for other users, such as a proxy
  without a password, would pass it on). Windows, in beta, hands the browser the link as an
  argument: on a computer you share there, sign in with the token instead.
- **Every token has full access.** There are no partial rights: whoever signs in can do what you
  can, running commands through an Agent included. Give each other device a token of its own, so
  that it can be revoked alone. The CLI, `bazilion open` and `bazilion dashboard` send the token
  of a home only to the daemon of that home, on the port it says it listens on
  (`daemon.port`), never to whatever answers on Bazilion's usual port while it is stopped.
- **Other users of this computer** can connect to those ports but need a token, and cannot read
  the home. Nor can they drive an Agent's own browser: it opens no debugging port, the daemon
  drives it over a pipe, and the one address the daemon opens on this computer for that answers
  only to a secret that never leaves the daemon's memory. That browser's proxy does listen
  here without a credential: it fetches public addresses for whoever asks, as they could
  themselves, and holds nothing of the browser. Agents reach your own Chrome through Bazilion's
  extension ([browser](browser-research.md#your-running-browser)), which obeys only a Bazilion
  that proves it holds the key in your home, and Bazilion takes only an extension that proves
  the same: Chrome's remote-debugging switch stays off. A browser you started with
  `--remote-debugging-port` answers every user of the computer, with your logins. Do not start
  one that way on a computer you share with people you do not trust. An Agent's tabs, in its own
  browser or in yours, never open Bazilion's own pages, even with private addresses allowed: in
  your Chrome they are signed in as you.
- **Cookies on 127.0.0.1 are not tied to a port.** Your browser sends Bazilion's session cookie
  to any server on 127.0.0.1 it visits, whatever its port. A program of another user on this
  computer that serves a page there, and that you open, could take it: on a computer you share,
  open no page on 127.0.0.1 you do not know, and no page that user sends you to. That includes
  the address `bazilion open` and `bazilion dashboard` start your browser with on Linux, once
  it has stopped answering (the sign-in took more than two minutes, or was stopped): its port
  is free for anyone. Close a tab that could not reach it, and run `bazilion open` again.

Not there: a limit on sign-in attempts (the tokens are too long to guess), rights per token, more
than one person.

## The home

`~/.bazilion` (or `BAZILION_HOME`) is closed to the other users of the computer (mode 700). A
home made before 0.69.0 was not: the daemon closes it once, the first time it starts, and leaves
it alone if you open it again on purpose (a `BAZILION_HOME` that is your own home directory is
never touched). Inside it, `auth.json`, the database and the conversations are closed file by
file as well; the other files rely on the home being closed.

- **What you enter as a key, token or password is encrypted** in the database (AES-256-GCM, the
  key derived from the bootstrap token in `auth.json`). This protects a database that travels
  alone: a copy sent with a bug report, a file in the wrong backup. It does not protect against
  whoever can read both files, which is every program that runs as you. Stored as written: a
  key typed into the address or the arguments of an MCP server, and the token of another
  Bazilion that `bazilion login` keeps in `auth.json`.
- **Nothing else is encrypted:** conversations, Agent documents, memory, results and the rest of
  the database are plain files. Use the disk encryption of your system.
- **A backup holds every saved credential**, with the `auth.json` that opens them, and is plain
  unless made with `--recipient` ([backup](backup.md)). Browser profiles, which hold site logins,
  are left out. A scheduled backup is a file only you can read, in the folder you name, and plain
  unless `BAZILION_BACKUP_RECIPIENT` names an age recipient. A folder Bazilion makes is closed to
  other users; one that was already there keeps its own rights.

## What an Agent can reach

### Commands on this computer (`BAZILION_BASH_SANDBOX=off`)

A command runs as you, with nothing in between.

- It can read, change and delete any file you can: your documents, your SSH and cloud keys, and
  the Bazilion home itself, with `auth.json`, the database and every other Agent's and Team's
  files. Agents are not isolated from each other.
- It can use the network, and install and start programs.
- Its environment holds the provider keys and the other secrets saved under Setup, and whatever
  the daemon was started with. Bazilion's own credentials are taken out: the bootstrap token,
  the ChatGPT sign-in, the Telegram bot token, the key that signs notifications to your devices,
  MCP tokens and variables.

### Commands in Docker (`BAZILION_BASH_SANDBOX=docker`)

Each command runs in a fresh container ([coding](coding-environments.md#host-or-docker)):

- no network, a read-only system, no capabilities, your user id, at most 256 processes, a local
  image that is never pulled;
- it sees the Team's folder, and read-only its memory notes, the Agent's uploads and its
  attached skills, and nothing else of this computer: not `auth.json`, the database, other Teams or the
  browser profiles;
- its environment holds no key of yours, only the secrets given to that Agent, by name;
- the file tools take the container's paths and are checked by where a path really leads.

Not there: a memory or processor limit; isolation between the Agents of one Team, who share its
folder. The boundary is Docker's own: Bazilion adds nothing against a fault in Docker or the
kernel. If Docker or the image is missing, commands fail; nothing falls back to this computer.

### What runs on this computer in both modes

Docker mode confines commands and files, not the other tools:

- **Web fetch and search** have the network. A fetch refuses loopback, private and link-local
  addresses, also behind a name or a redirect ([web research](web-research.md)).
- **The browser** is a Chrome on this computer with a profile of its own, behind a proxy with
  the same refusals (unless `BAZILION_BROWSER_ALLOW_PRIVATE_NETWORK` takes them away). In
  [your running browser](browser-research.md#your-running-browser) the Agent acts as you, with
  your logins, and the checks are weaker; a conversation that moves there asks first, unless
  you made it where conversations start. A page is given files (`browser_upload`) of the Agent's
  workspace and uploads only, as copies: a link swapped in for the file afterwards reaches
  nothing outside the sandbox.
- **MCP servers** started as programs (stdio) run as you, with your provider keys in their
  environment, whatever the commands setting: they are programs you trust ([MCP](mcp.md)).

So an Agent in Docker mode can still send what it has read to the internet, through a fetch, the
browser or an MCP tool.

## Notifications to your devices

Off until you turn them on, device by device ([phone and tablet](phone.md#notifications)).

- **They travel through the push service of the device's browser** (Google, Apple or Mozilla),
  encrypted for that one browser: the service sees that a message goes to it, when and how
  large, and none of what it says. The daemon sends to the address the browser gave, over HTTPS
  only, and never to a private or loopback address.
- **The sender is a key made for this home**, kept encrypted with the saved secrets and out of
  what Agent tools run with. Without it nobody can send to your devices; a database that
  travels alone does not hold it readable.
- **A device is a browser session.** Logging out, revoking the session or its token, or 30 days
  without use ends its notifications. Whoever holds an unlocked device reads what its
  notifications show: the Agent's name and the start of a question or a reply.

## What steers an Agent

- **What it reads.** A page, a file, a message from another Agent or the result of a tool can
  carry instructions, and a model may follow them. On this computer that ends in commands run as
  you. Docker mode, and care with what unattended Agents (schedules, Telegram) are pointed at,
  are the defences; no setting makes a model immune.
- **Dangerous-command approval** (`BAZILION_BASH_APPROVAL`, off until you switch it on) stops
  flagged commands to ask you, and denies them when nobody is there to answer. It recognises
  commands by pattern: a tripwire against accidents, not a boundary. A rule you keep, or the
  review model, can let a flagged command run with nobody there.
- **Skills** are instructions and scripts that run with the Agent's rights. An imported
  `SKILL.md` is scanned for suspicious text, and one in which something is found is refused
  until you force it; its scripts are not scanned. An Agent also writes skills for itself, with
  nobody asked first: what it read can so end in a skill that steers its later turns. Such a
  skill passes the same scan, is its author's alone until you attach it elsewhere (its author
  can then no longer rewrite it), and is listed with who wrote it under **Manage → Skills**
  ([skills](skills.md)).
- **About you** is written by you and by the Agents of every Team that reads it, and is in the
  instructions of them all: what one Agent writes there, every other Agent is told
  ([About you](about-you.md)).
- **Telegram:** everyone on the allowed list drives Agents with your rights (only you approve
  commands and change the list), and everyone in the group can read the topics
  ([Telegram](telegram.md)).
- **Team Policy** limits which Agents may message which, and which may only answer
  ([Team Policy](team-policy.md)); it does not limit files.

## Secrets in conversations

Saved secrets are replaced by `[REDACTED]`, by exact value, in what commands print, tool results,
transcripts and job logs. Not caught: a value a command transforms (base64, split in two), a
saved setting shorter than eight characters (an Agent's own secrets are caught at any length),
a value saved under a name that does not read as a key, token or password (an MCP server's
`DATABASE_URL`), what a command writes into a file, and what it sends elsewhere.

## Installing and updating

The installer comes from bazilion.com over HTTPS and checks the Node.js it downloads against
nodejs.org's list of checksums. Bazilion itself comes from the npm registry, at install and at
every [update](upgrades.md), with npm's own integrity check and no signature of ours. A registry
set with `npm_config_registry` is trusted the same way.

## When something leaked

- **A device token, or a lost device:** revoke its token under **Setup → You and your devices**, or
  with `bazilion token revoke <id>`. Its browser sessions end at once.
- **The bootstrap token** (`auth.json`): replace it, with **Replace** on its row under **Setup → You
  and your devices** or `bazilion token replace`. The old one stops signing in at once, the browsers
  signed in with it are signed out (other than the one that asked), and the saved secrets are
  encrypted again with the new one, which `bazilion token show-local` prints. Device tokens and
  their sessions stay: whoever held the token could have made one, so look through the tokens and
  sessions on that page and revoke what you do not know.
- **`auth.json` together with the database, or a backup:** every saved key was readable. Replace
  the bootstrap token, then replace each key where it comes from (the model providers, search
  and the other tools, the Telegram bot, MCP servers, what you gave single Agents) and sign in
  to ChatGPT again.
- **A provider key:** replace it at the provider, then save the new one under Setup.

Restoring a backup brings back the tokens of its time, the bootstrap token included: revoke and
replace again afterwards. A lost `auth.json` cannot be made again: Bazilion does not start on
that home, and the saved secrets cannot be read without it. Keep a backup.

## Reporting a vulnerability

Privately, not in a public issue: [SECURITY.md](../SECURITY.md) says how.
