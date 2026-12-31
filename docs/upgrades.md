# Upgrading Bazilion

Bazilion says when a newer release is out, and updates itself when you say so. Running the
installer again, or npm, works as before ([by hand](#by-hand)). What an upgrade within 1.x keeps
working is in [compatibility](compatibility.md).

## From Bazilion itself

When it starts and once a day, Bazilion asks the npm registry which release is the latest. When
one is newer than the one that runs, **Update** shows at the top of every page, and the Version
line of **Setup → System** says which release it is, with a link to What's new. **Look for new
releases** on that card switches this off (the `BAZILION_UPDATE_CHECK` setting); **Look now** and
`bazilion update --check` ask at once, whatever the switch says. Nothing is installed by itself.

**Update now** on that card, or `bazilion update` in a terminal, updates Bazilion:

1. After you confirm, it waits for the turns that are running to finish, for the pictures,
   videos and sounds being made (the provider bills them whether or not they are saved), and for what a
   helper or a background job that just ended has to tell its Agent; **Do not update**, or
   `bazilion update --cancel`, gives it up meanwhile. It does not wait for a turn that only
   waits for you (a command to allow, a question): what it asked is kept, and the turn goes on
   with your answer after the update. It does wait when a helper or a job has something to tell
   an Agent that such a turn holds, since that is told only once the turn has ended: answer it,
   or stop it. Nor does it wait for a summary being made
   [ahead of time](conversations.md#summaries-ahead-of-time). Background jobs still running are
   stopped and their Agents told, as at any restart.
2. Bazilion stops, and npm installs the release beside the one that was running; then the two
   change places. A release that cannot be downloaded changes nothing, and **Update now** can
   be tried again.
3. The new release starts. Open pages say **Updating Bazilion** and come back by themselves; all
   of it takes about a minute.
4. If the new release does not start (it ends with an error, or its daemon or its web UI does
   not answer within five minutes), the release before is put back and started. When the new
   one had already upgraded the database, the copy from before that upgrade is put back as
   well, and the upgraded database is kept as
   `upgrades/bazilion-failed-update-<version>-<time>.db`: what Bazilion wrote to it in those
   minutes is there, not in the one put back. Every page says that the update failed, and the
   Version card keeps what the release said, until you dismiss it. What the release had changed
   in other files of the home stays.

An update is over when the new release has answered, or the one before is back. Stopping Bazilion
while the release is still being downloaded gives the update up: the release that ran runs on,
and the update can be asked for again. From then on, stopping it (Ctrl+C, a stop of the service,
a power cut) puts nothing back: the next start goes on with the update, with the release before
still kept in case the new one does not start. Should Bazilion not start at all after a power cut
during an update, run the installer again (below); it installs the release anew and keeps the
home.

Bazilion can update itself when it was started by `bazilion dashboard`, as the Bazilion app on
macOS and the service on Linux start it, and was installed by the one-line installer or by
`npm install -g` into a folder you may write. Otherwise the card and `bazilion update` say why,
and give the command to run where there is one: a source checkout, an install that needs `sudo`,
a daemon started alone with `bazilion serve`, or a release that needs a newer Node.js than this
install has (the installer brings its own; with npm, install that Node.js first).

The update is carried out by the `bazilion dashboard` that was running. It stays the release it
was until Bazilion is next started from nothing (a login, a restart of the service); the daemon
and the web UI it runs are the new release. The daemon and that process pass the update to each
other in `update.json` in the home, which is removed when you dismiss the outcome. While one
`bazilion dashboard` carries an update out, a second one started on the same home refuses. If
that process is killed, the Bazilion it runs ends with it, and the service starts Bazilion again.

Each release carries the list of the packages it depends on, at the versions it was checked with
(`npm-shrinkwrap.json`), and npm installs exactly those, whether it updates Bazilion, runs the
installer or is run by hand. A package published later, even one that names another not yet out,
does not change what a release installs (since 0.90.0).

The registry asked, and installed from, is npm's own, or the one the `npm_config_registry`
environment variable names where Bazilion was started; `bazilion app install` and
`bazilion service install` keep it for the service they make. A registry set only in an `.npmrc`
is the one npm installs from, but not the one asked for the latest release.

## By hand

Installed with the one-line installer, run it again: it updates Bazilion and restarts it where
it runs in the background ([installing](install.md)).

```sh
curl -fsSL https://bazilion.com/install.sh | bash
```

Installed with npm:

```sh
npm install -g bazilion@latest     # or run npx bazilion@latest dashboard
bazilion app install               # macOS, when you use the Bazilion app: restarts it
bazilion service install           # Linux, when you use the service: restarts it
```

Bazilion needs Node.js 26.12.1 or a later 26.x release; the CLI refuses any other Node before it
starts. A refusal caused by the Node version means upgrading Node, never resetting the home.

A browser tab left open across an upgrade still runs the page it loaded. Every answer of the web
server says which build it comes from, so the tab notices the new release (at the latest when its
live updates come back after the restart) and says **Bazilion was updated** with **Reload**; what
you had typed and not sent is kept across the reload. When the tab needs a part of the web UI it
had not loaded yet (the Connections map, a dialog), that part is gone from the new release, so it
reloads itself once. **Retry**, on a page that could not load while Bazilion restarted, reloads
the whole page, so it shows the release that answers.

## What a stop does to running work

An update waits for the turns that run, and cuts short only one that waits for you. A restart
of the service, the installer run again or a power cut wait for nothing. Since 0.104.0 that
costs little:

- **A turn that was running** goes on by itself when Bazilion has started again: a chat's, a
  follow-up's, a Telegram message's, a schedule's run, and one an Agent's own background work
  started. The Agent is told that Bazilion was stopped and has started again, that the step it
  was at did not finish, and to check what it left before carrying on; the conversation shows
  that as an update. A page that shows the conversation follows it again.
- **What waited for you** (a command or a tool to allow, a question, something to do, a
  secret) is kept and waits again ([questions](questions.md#through-a-restart)).
- A turn that already went on once and is cut again before one of its own steps ended is not
  taken up a second time, since it may be what stops Bazilion; nor is one cut at the very step
  (the same tool, called the same way) that it was at when it was cut before. Its follow-up or
  schedule run then fails as interrupted, as one that a stop cut short did before 0.104.0. One
  that waits for you is kept all the same: it does nothing until you answer.
- A turn cut before its message was saved in the conversation (in its first moments, while a
  model was being loaded or files were read) is not gone on with: there is nothing yet to go on
  from, and its follow-up or schedule run fails as interrupted.
- While Bazilion stops, nothing that waits for you can be answered: an answer given in those
  seconds is refused, and what was asked waits again after the start.
- A helper ends with the stop, and so does a summary being made ahead of time, which no update
  waits for; a teammate's message that was being read is given to its Agent again.

How it works is in the [agent engine](agent-engine.md#what-a-start-goes-on-with).

## The database

An upgrade keeps your home. The daemon brings its database up to the new release when it starts:

1. It copies the database to `upgrades/bazilion-schema-<version>-<time>.db` in the home, readable
   by you only.
2. It applies the release's migrations in one transaction and checks the result against the
   schema the release ships. Only then does it commit, and it logs
   `bazilion upgraded the database from schema 1 to 2; the database as it was is kept at …`.

When a migration fails, nothing it did is kept: the daemon refuses to start, says why, leaves
the home as it was and removes the copy it made. Report the message; do not reset the home. In
the rare case the message says part of the upgrade may have been kept, put back the copy it names
(below).

Homes from 0.26.0 to 0.62.0 have no schema version. A later release takes such a home as
version 1 when its schema is exactly the one those releases shipped, and upgrades it from there.

0.66.0 removed reviewed learning. Upgrading a home from before it adds each Agent's approved
private lessons to its `SOUL.md`, under **Lessons the human approved**, once the database
upgrade has succeeded, so the Agent keeps following them; shared lessons stay notes in the Team's
memory. Proposals still waiting, rejected or revoked lessons and the history of reviews are
dropped; the copy in `upgrades/` keeps them.

0.67.0 removed `AGENTS.md` and `TOOLS.md` from Agent homes and templates. When the daemon starts
and finds one, it moves what the file says into `SOUL.md`, which is in the Agent's instructions on
every turn: the role at the top of an `AGENTS.md` goes to the top, its approved lessons to the end,
and text the built-in default did not have under **How you work** (from `AGENTS.md`) or **Tools**
(from `TOOLS.md`). A `SOUL.md` that is still a built-in default becomes today's. The files as they
were, `SOUL.md` included, are kept in `upgrades/agent-files-<time>/`; then the two are removed. A
home it cannot move, because one of those files is a link, is left as it is with a line in the
daemon log, and what its old files say is not in the Agent's instructions until you replace the
link with the file it points to and restart Bazilion.

0.70.0 made [About you](about-you.md) the home's: upgrading a home from before it turns the
USER.md of the Default Team (the one whose ID is `default`, whatever it is called now) into About
you, which every Team reads from then on, and leaves that
Team's own notes empty, so its Agents are told what they were told before. Every other Team
keeps its text as its notes. A line that both then hold is said twice to those Agents until you
or an Agent tidy it; a Team that should not be told About you has a switch for that.

0.99.0 moved what an Agent does out of `SOUL.md` into `ROLE.md`, so that the Agents that work with
it can read it (`agent_card`) without reading who it is. When the daemon starts and finds an Agent
or template without a `ROLE.md`, it moves there the two parts Bazilion wrote in `SOUL.md`: the role
at its top (**Your role**, up to the `---` line after it) and each **How you work** section. The
rest stays, lessons and tool notes included. A `SOUL.md` that is still a built-in default becomes
today's; in one you changed, only the default's own lines that said it held the role change. Each
`SOUL.md` as it was is kept in `upgrades/role-files-<time>/`. A `SOUL.md` that is a link is left
as it is, with a line in the daemon log, until you replace the link with the file and restart.

0.99.0 also gave each message between Agents a state ([messages between
Agents](schedules-and-messages.md#messages-between-agents)). Upgrading a home from before it
gives every message the state its record shows: one unread is waiting, one read is answered when
a reply to it was sent, stopped when you stopped its exchange, and read otherwise. Every
conversation from before stays one with you; the next request an Agent gets opens one of its own.

0.101.0 searches memory in an index of its own, with models of your providers ([how notes are
found](schedules-and-messages.md#how-notes-are-found)). When the daemon starts it removes from
`memory/` the index of the releases before it, and from `models/` the model files they
downloaded; the folder goes too, unless you keep something else in it. The notes stay as they
are and are indexed again, and embedded again where the home names a provider's embedding
model. A home that searched by meaning with the downloaded model finds notes by their words
until you name a provider's embedding model: Attention says so, and Setup → What Agents can
do, **Memory search**, says which providers have one.

0.102.0 keeps a note's vectors by the model that made them, so that an embedding model can
have a fallback, and the index also holds what the Agents' conversations said
([what was said in conversations](schedules-and-messages.md#what-was-said-in-conversations)).
The index of 0.101.0 is made again at the first start, from the notes and from every
conversation's file, read once in the background. A home that searches by meaning embeds
every note once more, and then every message of the conversations where the embedding model
is on a server of yours, which keeps that server busy for a while in a home with long
conversations: until a message is embedded it is found by its words.

0.103.0 calls the local server that was `multi-gufo` by its own name, `llama-swap`
([a llama-swap server](models-and-providers.md#a-llama-swap-server)). Upgrading a home moves
what it holds under the old name: the saved address and key (`MULTI_GUFO_URL` and
`MULTI_GUFO_API_KEY`, now `LLAMA_SWAP_URL` and `LLAMA_SWAP_API_KEY`), the provider's chat models
and its last test, and every model chosen as `multi-gufo:<model>` for a template, an Agent or an
ability, which is `llama-swap:<model>` from then on. Conversations stay as they were written,
and their replies count as this provider's in Usage as before. What is not in the home is yours
to change: an address or a key given in the daemon's environment under the old names is no
longer read, and a command or script that names a model as `multi-gufo:<model>` names a
provider that is not there. A home that searches memory by meaning on this server embeds its
notes and messages once more, since a vector is kept by the model that made it, as the settings
name it.

0.104.0 writes down the turns that run and what Agents asked you (two tables, `running_turns`
and `waiting_asks`), so that a start goes on with a turn a stop cut short and nothing that waits
for you is lost ([what a stop does to running work](#what-a-stop-does-to-running-work)). Both
start empty, and there is nothing to do by hand: a turn that was running, and a card that
waited, when the release before it stopped ended with that release, as they always had.

Copies in `upgrades/` stay until you delete them. Backups leave them out, and
`bazilion uninstall` deletes them with the rest of the home.

A copy belongs with the `auth.json` of its time: the saved secrets in it are encrypted with that
bootstrap token. When the token is replaced (`bazilion token replace`), the file from before is
kept as `upgrades/auth-until-<time>.json`, for the copies made until then.

### Going back to an earlier release

A release refuses a home that a later release has already upgraded, and says so. Releases up to
0.62.0 call that home incompatible and suggest a reset: do not reset it. To go back:

1. Stop the daemon.
2. Copy the file from `upgrades/` that the upgrade made over `bazilion.db`, and delete
   `bazilion.db-wal` and `bazilion.db-shm`. When the bootstrap token was replaced after that
   copy was made, also copy the earliest `upgrades/auth-until-<time>.json` whose time is after
   the copy's over `auth.json`. The old token signs in again: replace it once more afterwards.
3. Install the earlier release and start it.

What changed in the database since that upgrade is lost; files in the home (conversations,
memory, Team workspaces) are not touched. Going back before 0.67.0, the Agents keep working with
their `SOUL.md` alone; to have their old `AGENTS.md` and `TOOLS.md` again, copy them back from
`upgrades/agent-files-<time>/`, with the `SOUL.md` kept there. Going back before 0.99.0, the
Agents no longer read their `ROLE.md`: copy each `SOUL.md` back from `upgrades/role-files-<time>/`
to have their roles and rules again. Going back before 0.103.0, the database from before names
the local server as that release does; replies written since count in its Usage as a provider it
does not know. Going back before 0.102.0, the earlier release makes its memory index again and embeds the
notes again. Going back before 0.101.0, the earlier release makes its
memory index again, and downloads its model again (about 330 MB) when it searches by meaning.
Going back before 0.70.0, the
skills Agents wrote since stay in `skills/` as files the earlier release treats as imported.
