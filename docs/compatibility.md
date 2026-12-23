# Compatibility

From 1.0, every 1.x release keeps what this page lists working as the guides describe it. A change
that would break any of it waits for 2.0, whose notes list each break and how to move.

## What every 1.x release keeps

- **Your home.** A release opens the home of any earlier release, from 0.26.0 on, and upgrades it
  in place when it starts: your Agents, Teams, conversations, files, settings, keys and schedules
  stay. It never asks for a reset ([upgrades](upgrades.md)).
- **The CLI.** Commands and their flags keep their names and meaning, and so do the exit statuses:
  0 done, 1 failed, 2 a mistake in the command line or a request refused as invalid, 3 a conflict
  (the Agent is busy), 4 not signed in. A flag a command does not take is refused; a command that
  deletes for good asks first, or takes `--yes`.
- **Settings.** Every setting `bazilion config list` shows, under its name, with the values it
  takes, whether stored or in the environment; and the environment variables the guides tell you
  to set: `BAZILION_HOME`, `BAZILION_SERVER`, `BAZILION_TOKEN`, `BAZILION_HOST`, `BAZILION_PORT`,
  `BAZILION_DAEMON_HOST`, `BAZILION_DAEMON_PORT`, and the installer's `BAZILION_VERSION` and
  `BAZILION_NO_OPEN`.
- **What Agents read and write.** `SOUL.md`, `ROLE.md`, `IDENTITY.md`, skills (`SKILL.md`), a Team's folder
  and its memory notes, and About you.
- **Backups.** An archive made by a release restores with any later 1.x release
  ([backup](backup.md)).
- **Where it runs.** Linux and macOS, installed with the one-line installer or with npm, and the
  Docker sandbox on Linux. Windows is in beta ([installing](install.md#windows-beta)), and outside
  this promise until it is not.

## What may change in any release

- Anything added: a release can add commands, flags, fields, settings and tools.
- The HTTP API under `/api`, and the `--json` output of CLI commands, which is what the API
  answers. Bazilion's CLI and web UI use it, and they ship with the daemon in the same package: a
  CLI on another computer ([private gateway](private-gateway.md)) is kept at the release of the
  Bazilion it talks to.
- The web UI's layout and words, the CLI's text output, and what Agents are told in their prompt.
- Defaults, the models suggested for a provider, and the version of Node.js and of Pi that a
  release brings. What's new says when one changes.
- A provider or a model that its maker withdraws, and anything a security fix cannot keep
  without leaving you exposed. What's new says so, and why.

## Going back

An upgrade that changes the database keeps a copy of it in `upgrades/` first, and an update that
does not start puts the previous release and that copy back by itself. Going back to an earlier
release by hand is not promised: a release refuses a database newer than its own.
