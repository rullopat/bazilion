---
id: BAZ-112
title: "Bazilion 1.0 (epic)"
status: draft
created: 2026-11-29
release: v1.0.0
---

# BAZ-112 — Bazilion 1.0 (epic)

## Outcome

Asked for on 2026-11-29: "a 1.0 epic that includes your recommendations and BAZ-108 and BAZ-110".
1.0 is Bazilion for one person, and a promise more than a list of features: the home survives
every upgrade, what the guides describe keeps working, a newcomer starts safely, it runs where it
says it runs, and updating takes one click.

## What 1.0 takes

Stories exist where a number is given; the others get one when picked.

1. **A compatibility promise:** what does not break without a 2.0 (the home, CLI commands,
   setting names, the HTTP API) and how a removal is announced. `AGENTS.md` says "no
   deprecation periods". **Needs your word:** it changes that standing decision. The names
   were settled first, in 0.74.0 (`agent-template`, `schedule`, `BAZILION_` settings).
2. **Safe to start** ([BAZ-114](../done/BAZ-114-safe-to-start.md)): first run asks where
   commands run, and a security page says what is protected and what is not. Shipped in 0.69.0.
3. **A bootstrap token that can be replaced** when it has leaked
   ([BAZ-115](../done/BAZ-115-replaceable-bootstrap-token.md)). Shipped in 0.69.0.
4. **macOS, supported or not:** its unit and browser suites and the installer run in CI since
   0.72.0 (Docker on Linux only). Open: whether the promise covers it.
5. **Checked against the real services:** `pnpm check:real` (0.72.0) calls each provider and
   paid tool once with the keys in the environment. Open: its first run with real keys.
6. **Skills Agents write** ([BAZ-104](../done/BAZ-104-skills-agents-write.md)). In 0.70.0.
7. **About you for every Team** ([BAZ-108](../done/BAZ-108-about-you-shared.md)). In 0.70.0.
8. **Other machines, phone and tablet** ([BAZ-110](BAZ-110-machines-phone-tablet.md)). The
   phone part shipped in 0.71.0 ([BAZ-116](../done/BAZ-116-phone-and-tablet.md)); the rest
   is after 1.0 (2026-12-03: "we leave BAZ-110 out of 1.0, since it's a big feature").
9. **Updating from the web UI** ([BAZ-113](../done/BAZ-113-updating-from-the-web-ui.md)): a
   notice when a newer release exists, and one click to take it. Shipped in 0.68.0.
10. **Housekeeping:** npm through its trusted publisher alone (0.72.0; `NPM_TOKEN` is left to
    delete), backups on a schedule ([BAZ-117](../done/BAZ-117-scheduled-backups.md), 0.71.0),
    ports away from developer tools (22945 and 22946, 0.73.0).
11. **Closed to the other users of the computer:** an Agent's browser without an open debugging
    port ([BAZ-118](../done/BAZ-118-browser-without-open-port.md)) and a private way to report
    a vulnerability (`SECURITY.md`). Shipped in 0.71.0.
12. **Your Chrome, allowed once,** through an extension ([BAZ-119](BAZ-119-chrome-extension.md)).
13. **A release candidate:** features frozen, the owner's home runs it on real work, then 1.0.

## Not in 1.0

More than one person ([BAZ-109](BAZ-109-more-than-one-person.md)), databases and apps Agents
make ([BAZ-111](BAZ-111-agents-own-apps.md)) and the rest of OpenClaw's tools
([BAZ-093](BAZ-093-later-tools.md)): Bazilion is "for one person", and 1.0 keeps that. Nor a
skill shared with every Agent (BAZ-104 keeps the sketch), nor the rest of BAZ-110.

## To decide

- What the promise covers (the HTTP API too?), how long ahead a removal is announced, macOS.
- How long the release candidate runs, and what counts as passing.
