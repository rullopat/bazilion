---
id: BAZ-112
title: "Bazilion 1.0 (epic)"
status: draft
created: 2026-11-29
release: v1.0.0
---

# BAZ-112 — Bazilion 1.0 (epic)

## Outcome

Drafted on 2026-11-29 from the recommendations of the time, with BAZ-108 and BAZ-110. 1.0 is
Bazilion for one person, and a promise more than a list of features: the home survives every
upgrade, what the guides describe keeps working, a newcomer starts safely, it runs where it says it
runs, and updating takes one click.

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
5. **Checked against the real services:** providers are tested with stand-ins, and
   `pnpm check:real` (0.72.0) calls each provider and paid tool with real keys before a release.
6. **Skills Agents write** ([BAZ-104](../done/BAZ-104-skills-agents-write.md)). In 0.70.0.
7. **About you for every Team** ([BAZ-108](../done/BAZ-108-about-you-shared.md)). In 0.70.0.
8. **Other machines, phone and tablet** ([BAZ-110](BAZ-110-machines-phone-tablet.md)). The
   phone part shipped in 0.71.0 ([BAZ-116](../done/BAZ-116-phone-and-tablet.md)); the rest
   is after 1.0 (left out on 2026-12-03, as a large feature).
9. **Updating from the web UI** ([BAZ-113](../done/BAZ-113-updating-from-the-web-ui.md)). 0.68.0.
10. **Housekeeping:** npm through its trusted publisher alone (0.72.0), backups on a schedule
    ([BAZ-117](../done/BAZ-117-scheduled-backups.md), 0.71.0), ports 22945 and 22946 (0.73.0).
11. **Closed to the other users of the computer:** an Agent's browser without an open debugging
    port ([BAZ-118](../done/BAZ-118-browser-without-open-port.md)), a private way to report a
    vulnerability (`SECURITY.md`), both 0.71.0, and the sign-in link out of command lines (0.82.0).
12. **Your Chrome, allowed once** ([BAZ-119](../done/BAZ-119-chrome-extension.md)). In 0.75.0.
13. **What was known and left** (2026-12-06: as stable as possible, with known bugs and design
    problems solved), 0.82.0: large requests only from someone signed in, an Agent's tabs at full
    pace, Telegram's pace, long conversations.
14. **Joined on 2026-12-08**, one release each: Models by what Agents can do with a fallback
    model ([BAZ-127](../done/BAZ-127-models-by-what-agents-can-do.md),
    [BAZ-128](../done/BAZ-128-a-fallback-model.md), 0.85.0), files shown as what they are
    ([BAZ-129](../done/BAZ-129-files-shown-as-what-they-are.md), 0.86.0) and a Markdown editor
    ([BAZ-130](../done/BAZ-130-a-markdown-editor.md), 0.87.0); on 2026-12-09, a viewer that fills
    the screen ([BAZ-139](../done/BAZ-139-a-viewer-that-fills-the-screen.md), 0.88.0) and Agents
    and Teams saved as templates
    ([BAZ-140](../done/BAZ-140-agents-and-teams-saved-as-templates.md), 0.89.0).
15. **A release candidate:** 0.90.0 is the first (2026-12-09), numbered as a release so that
    **Update now** brings it to existing homes, with updates that install the packages a release was
    checked with ([BAZ-141](../done/BAZ-141-an-update-installs-what-was-checked.md)). The second,
    0.91.0 (2026-12-10), holds what came up while using the first: Pi 1.9.0, a group of steps that
    stays open while its Agent works, a smooth press on the timeline, whole cards on a Team's page
    and a Team opened by its name. The third, 0.92.0 (2026-12-13), holds what was found while using
    the second: an emoji shown at once, a Team's memory kept in the home, Pi 1.10.0 and Pi's own
    suggested models, and an Agent's tabs in Chrome that no longer pile up. The fourth, 0.93.0
    (2026-12-14), holds the next findings: a lone action as a button, no role asked when adding an
    Agent, an identity for Agents that other Agents add, an Agent's SOUL.md and IDENTITY.md edited
    from its panel, and memory search that answers a question. Memory searched by meaning
    ([BAZ-142](../done/BAZ-142-memory-searched-by-meaning.md), 0.94.0) joined 1.0 the same day, and
    Windows in beta ([BAZ-143](../done/BAZ-143-windows-in-beta.md), 0.95.0) the day after. 0.96.0
    (2026-12-17) holds what reading an Agent's whole prompt showed
    ([BAZ-144](../done/BAZ-144-what-an-agent-is-told.md)). The eighth, 0.97.0 (2026-12-17), keeps a
    conversation cached for an hour where the provider allows it, and sends no account name
    ([BAZ-145](../done/BAZ-145-cached-for-an-hour.md)). Fixes to it followed: 0.97.1 (2026-12-18),
    Agents write skills without being asked; 0.97.2 (2026-12-19), approvals answered on Telegram,
    **Always** for an MCP tool, and schedules offered rather than added; 0.97.3, queued follow-ups
    wait for approvals and local servers say a model's window; 0.97.4, the Changes review with no
    clock to cut it short; 0.97.5, approvals from any terminal; 0.97.6, a Telegram outage logged
    once. The ninth, 0.98.0 (2026-12-21), reads a local server's list again and adds multi-gufo,
    with 0.98.1 and 0.98.2 (Pi 1.11.0) after it. On 2026-12-23 requests between Agents
    ([BAZ-151](../done/BAZ-151-requests-between-agents.md)) and an Agent's role in ROLE.md with its card
    ([BAZ-152](../done/BAZ-152-role-and-agent-card.md)) joined 1.0 for 0.99.0, so that the commands and
    the files they change are settled before the promise holds. Each candidate takes the next number, and 1.0.0 is the code
    of the last one.

## Not in 1.0

More than one person ([BAZ-109](BAZ-109-more-than-one-person.md)), databases and apps Agents
make ([BAZ-111](BAZ-111-agents-own-apps.md)) and the rest of OpenClaw's tools
([BAZ-093](BAZ-093-later-tools.md)): Bazilion is for one person, and 1.0 keeps that. Nor a
skill shared with every Agent (BAZ-104 keeps the sketch), nor the rest of BAZ-110.

## Decided

- 1.0.0 is released from the last candidate.
- After the first candidate only fixes go in, with one exception: requests between Agents and
  ROLE.md with the card (BAZ-151, BAZ-152), chosen on 2026-12-23 because they change commands and
  files the promise keeps.
