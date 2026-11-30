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

Stories exist where a number is given; the others get one when picked. The order is a suggestion.

1. **A compatibility promise:** what does not break without a 2.0 (the home, CLI commands,
   setting names, the HTTP API) and how a removal is announced. Today `AGENTS.md` says "no
   deprecation periods", 26 releases came out from 2026-11-20 to 2026-11-28, and 0.66.0 and
   0.67.0 removed features. **Needs your word:** it changes that standing decision.
2. **Safe to start** ([BAZ-114](../done/BAZ-114-safe-to-start.md)): first run asks where
   commands run, the host or Docker, instead of the host without asking; a security page says
   what Bazilion protects and what it does not. Shipped in 0.69.0.
3. **A bootstrap token that can be replaced**
   ([BAZ-115](../done/BAZ-115-replaceable-bootstrap-token.md)), for one that leaked: it could
   not be revoked, and the saved secrets are encrypted with it. Shipped in 0.69.0.
4. **macOS, supported or not:** the README says "macOS is untested" while there is a Mac app; CI
   runs the tests on Linux only. Run the whole suite on macOS in CI and say supported, or leave
   macOS out of the promise.
5. **Checked against the real services:** each provider and paid tool run once with a real key
   before a release (`x_search` shipped checked against a stand-in only).
6. **Skills Agents write for themselves** ([BAZ-104](BAZ-104-skills-agents-write.md)), promised
   when reviewed learning was removed.
7. **About you, shared by every Team** ([BAZ-108](BAZ-108-about-you-shared.md)).
8. **Other machines, phone and tablet** ([BAZ-110](BAZ-110-machines-phone-tablet.md)).
9. **Updating from the web UI** ([BAZ-113](../done/BAZ-113-updating-from-the-web-ui.md)): a
   notice when a newer release exists, and one click to take it. Shipped in 0.68.0.
10. **Housekeeping:** npm publishing without a token that expires every 90 days; backups on a
    schedule (today they are made by hand).
11. **A release candidate:** features frozen, then the owner's own home (on 0.65.x on
    2026-11-29) runs it on real work with no bug that touches data, then 1.0.

## Not in 1.0

More than one person ([BAZ-109](BAZ-109-more-than-one-person.md)), databases and apps Agents
make ([BAZ-111](BAZ-111-agents-own-apps.md)) and the rest of OpenClaw's tools
([BAZ-093](BAZ-093-later-tools.md)): the README says Bazilion is "for one person", and 1.0 keeps
that.

## To decide

- All of BAZ-110 before 1.0, or its phone part only, with nodes and installs talking after.
- What the promise covers (the HTTP API too?) and how long ahead a removal is announced.
- macOS in or out of the promise.
- How long the release candidate runs, and what counts as passing.
- Which 0.x release takes which item.
