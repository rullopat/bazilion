---
id: BAZ-138
title: "Many Bazilions run from one place"
status: draft
created: 2026-12-08
release: later
---

# BAZ-138 — Many Bazilions run from one place

## Outcome

Part of BAZ-134 (asked for on 2026-12-08: "centralization for example"). A customer with many
people runs a Bazilion for each of them. It wants their providers, sandbox, packages and
releases set in one place, and wants to see how they are.

Each Bazilion stays one person's, so its trust model holds. The central software is the
customer's own or made for them, and it talks to each Bazilion through `/api/v1` (BAZ-135) and
its events (BAZ-136).

## Scope

- **Managed settings:** a file the person cannot change (`/etc/bazilion/managed.json`, or
  `BAZILION_MANAGED`) names settings and their values, for example the sandbox (`docker`), the
  providers and models allowed, and tools on or off.
  - Setup shows them as set by the organisation;
  - `bazilion config set` refuses them;
  - provider keys can come from it without being shown.
- **Managed packages:** it names packages (BAZ-133) and where they come from. The Bazilion
  installs them, keeps them updated, and the person cannot remove them.
- **Managed releases:** a registry address and the release to stay on, for **Update now** and
  `bazilion update`.
- **Reported:** `/api/v1/status` gives version, health, usage, Attention and the packages
  installed, so the central software sees every Bazilion in one list.
- **What is not managed stays the person's:** their Agents, conversations, About you and
  settings.

## Not in this story

- The central software itself, which is made per customer on these surfaces.
- One Bazilion for many people (BAZ-109).
- A sign-in through the customer's identity provider. The gateway (Tailscale) already says whose
  device it is.

## To decide

- A local file only, or also pulled from an address the central software serves.
- Whether a managed home's owner may still use host execution.

## Checks

- Daemon tests: a managed setting refused by the page and the CLI, a managed package kept
  installed, a status report.
- The install check run with a managed file, and an update to the release it names.
