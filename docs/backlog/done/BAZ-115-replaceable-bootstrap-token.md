---
id: BAZ-115
title: "A bootstrap token that can be replaced"
status: done
created: 2026-11-30
shipped: 2026-11-30
release: v0.69.0
---

# BAZ-115 — A bootstrap token that can be replaced

## Outcome

From the 1.0 epic ([BAZ-112](../draft/BAZ-112-bazilion-1-0.md), item 3), asked for on 2026-11-30
as "what is planned for 0.69.0". The token in `auth.json` could not be revoked, and the saved
secrets are encrypted with it, so a leaked one had no fix. It can now be replaced.

## As built

- **Replace** on the bootstrap token's row under **Setup → Access**, and `bazilion token
  replace`: after a confirmation, a new token is written to `auth.json`, the old one stops
  signing in at once, and every saved secret is encrypted again with the new one.
- **Sessions:** the browser that asked stays signed in; every other session opened with the old
  token ends. Asked from a terminal, all of them end, and `bazilion open` signs one in again.
  Device tokens and their sessions are not touched.
- **Together or not at all:** `auth.json` first names both tokens, then one database
  transaction does the rest, then the file names the new one alone. Cut short in between, the
  next start keeps the token the database holds. No change to the database's schema.
- **A running daemon goes on:** what started before the replacement (a turn, the Telegram bot,
  a token refresh) still reads and writes the secrets.
- **The `auth.json` from before** is kept as `upgrades/auth-until-<time>.json`: the database
  copies made before now open with it, not with the new one.
- **Refused during an update:** a release that does not start gets the database of before
  back, which goes with the token of then.
- **A backup** takes `auth.json` with its snapshot and checks the two against each other, so it
  is a pair whenever the token is replaced. `bazilion login` writes the file in one go.
- The new token is never sent or printed: `bazilion token show-local` prints it on the
  daemon's computer.

## Decided while building (not asked)

- The token still seeds the encryption; a separate key was not introduced.
- The old `auth.json` is kept in the home: it opens nothing but old copies in the same folder.
- A remote CLI signed in with the old bootstrap token is told to sign in again.

## Limits

- A backup made before the replacement restores the old token with it ([backup](../../backup.md)).
- Whoever had the old token and a copy of the database could read the secrets in that copy:
  replace those keys at their providers too.
- A lost `auth.json` is still not recoverable: the secrets cannot be read without it.

## Not done

Recovering a home whose `auth.json` is gone; a key separate from the token; tokens with less
than full access.
