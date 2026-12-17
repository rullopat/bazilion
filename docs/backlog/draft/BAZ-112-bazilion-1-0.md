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

1. **A compatibility promise** ([compatibility](../../compatibility.md)), accepted 2026-12-03:
   the home, CLI commands and flags, setting names, Agents' files, backups, Linux and macOS keep
   working through 1.x; the HTTP API and `--json` may change. A break waits for 2.0. Names: 0.77.0.
2. **Safe to start** ([BAZ-114](../done/BAZ-114-safe-to-start.md)): first run asks where
   commands run, and a security page says what is protected and what is not. Shipped in 0.69.0.
3. **A bootstrap token that can be replaced** when it has leaked
   ([BAZ-115](../done/BAZ-115-replaceable-bootstrap-token.md)). Shipped in 0.69.0.
4. **macOS, supported:** its unit and browser suites and the installer run in CI since
   0.72.0 (Docker on Linux only), and the promise covers it.
5. **Checked against the real services the owner uses:** on 2026-12-03 every provider of their
   home answered **Test again** on Setup → Models, and llama.cpp ran at work. The rest is tested
   with stand-ins; `pnpm check:real` (0.72.0) calls any with a key in the environment.
6. **Skills Agents write** ([BAZ-104](../done/BAZ-104-skills-agents-write.md)). In 0.70.0.
7. **About you for every Team** ([BAZ-108](../done/BAZ-108-about-you-shared.md)). In 0.70.0.
8. **Other machines, phone and tablet** ([BAZ-110](BAZ-110-machines-phone-tablet.md)). The
   phone part shipped in 0.71.0 ([BAZ-116](../done/BAZ-116-phone-and-tablet.md)); the rest
   is after 1.0 (2026-12-03: "we leave BAZ-110 out of 1.0, since it's a big feature").
9. **Updating from the web UI** ([BAZ-113](../done/BAZ-113-updating-from-the-web-ui.md)). 0.68.0.
10. **Housekeeping:** npm through its trusted publisher alone (0.72.0), backups on a schedule
    ([BAZ-117](../done/BAZ-117-scheduled-backups.md), 0.71.0), ports 22945 and 22946 (0.73.0).
11. **Closed to the other users of the computer:** an Agent's browser without an open debugging
    port ([BAZ-118](../done/BAZ-118-browser-without-open-port.md)), a private way to report a
    vulnerability (`SECURITY.md`), both 0.71.0, and the sign-in link out of command lines (0.82.0).
12. **Your Chrome, allowed once** ([BAZ-119](../done/BAZ-119-chrome-extension.md)). In 0.75.0.
13. **What was known and left** (2026-12-06: "as most stable as possible with known bugs and
    design problems solved"), 0.82.0: large requests only from someone signed in, an Agent's tabs
    at full pace, Telegram's pace, long conversations. Open: `pnpm check:real` with real keys.
14. **Asked for on 2026-12-08**, one release each: Models by what Agents can do with a fallback
    model ([BAZ-127](../done/BAZ-127-models-by-what-agents-can-do.md),
    [BAZ-128](../done/BAZ-128-a-fallback-model.md), 0.85.0), files shown as what they are
    ([BAZ-129](../done/BAZ-129-files-shown-as-what-they-are.md), 0.86.0) and a Markdown editor
    ([BAZ-130](../done/BAZ-130-a-markdown-editor.md), 0.87.0); on 2026-12-09, a viewer that fills
    the screen ([BAZ-139](../done/BAZ-139-a-viewer-that-fills-the-screen.md), 0.88.0) and Agents
    and Teams saved as templates
    ([BAZ-140](../done/BAZ-140-agents-and-teams-saved-as-templates.md), 0.89.0).
15. **A release candidate:** 0.90.0 is the first (2026-12-09: "lets do the first release
    candidate"), numbered as a release so that **Update now** brings it to the owner's home, with
    updates that install the packages a release was checked with
    ([BAZ-141](../done/BAZ-141-an-update-installs-what-was-checked.md)). The second, 0.91.0
    (2026-12-10), holds what the owner asked for while using the first: Pi 1.9.0, a group of
    steps that stays open while its Agent works, a smooth press on the timeline, whole cards on a
    Team's page and a Team opened by its name. The third, 0.92.0 (2026-12-13), holds what the
    owner found while using the second: an emoji shown at once, a Team's memory kept in the home,
    Pi 1.10.0 and Pi's own suggested models, and an Agent's tabs in Chrome that no longer pile up.
    The fourth, 0.93.0 (2026-12-14), holds the owner's next findings: a lone action as a button,
    no role asked when adding an Agent, an identity for Agents that other Agents add, an Agent's
    SOUL.md and IDENTITY.md edited from its panel, and memory search that answers a question.
    Memory searched by meaning ([BAZ-142](../done/BAZ-142-memory-searched-by-meaning.md), 0.94.0) joined
    1.0 the same day, and Windows in beta ([BAZ-143](../done/BAZ-143-windows-in-beta.md), 0.95.0) the
    day after. 0.96.0 (2026-12-17) holds what reading an Agent's whole prompt showed
    ([BAZ-144](../done/BAZ-144-what-an-agent-is-told.md)).
    Each candidate is the next number the owner chooses, and 1.0.0 is the code of the last one.

## Not in 1.0

More than one person ([BAZ-109](BAZ-109-more-than-one-person.md)), databases and apps Agents
make ([BAZ-111](BAZ-111-agents-own-apps.md)) and the rest of OpenClaw's tools
([BAZ-093](BAZ-093-later-tools.md)): Bazilion is "for one person", and 1.0 keeps that. Nor a
skill shared with every Agent (BAZ-104 keeps the sketch), nor the rest of BAZ-110.

## Decided

- The candidate passes when the owner says so, having used it on their home (2026-12-09).
