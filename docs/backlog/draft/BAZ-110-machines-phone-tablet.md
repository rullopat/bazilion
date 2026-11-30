---
id: BAZ-110
title: "Other machines, phone and tablet"
status: draft
created: 2026-11-29
release: v1.0.0
---

# BAZ-110 — Other machines, phone and tablet

## Outcome

Asked for on 2026-11-29: working with "multiple Bazilion installed on multiple servers or for
example on my phone or tablet". Bazilion is easy to use from a phone or tablet, Agents can work
on other servers, and, if needed, two Bazilions work together.

## Today

- A phone or tablet opens the web UI through Tailscale Serve (`BAZILION_PUBLIC_ORIGIN`) with a
  device token each, as does a remote CLI; Funnel and public proxies are not supported. On a
  narrow screen the list, the conversation and the panel take turns.
- **Part 1 shipped in 0.71.0** as [BAZ-116](../done/BAZ-116-phone-and-tablet.md): Bazilion goes
  on the home screen, and a device is notified while it is closed.
- Agents run commands only on the daemon's machine (host or Docker). Two Bazilions know nothing
  of each other.

## Elsewhere (researched 2026-11-29)

None keeps two installs in sync: each has one hub that holds everything.
- **OpenClaw:** one Gateway per host; remote over an SSH tunnel or Tailscale. Nodes (macOS, iOS,
  watchOS, Android, headless) are "peripherals, not gateways": camera, screen, location,
  `system.run`; paired with a setup code valid 10 minutes. The phone apps are chat clients with
  approvals, an offline outbox and push. Gateways talk over A2A (JSON-RPC, a token per peer):
  "peers send tasks, not user commands". docs.openclaw.ai/nodes.md, /channels/a2a.md
- **Hermes:** the Desktop app opens in a phone's browser and connects to several gateways at
  once (local, SSH, Hermes Cloud); commands can run over SSH, Docker or cloud sandboxes; an A2A
  plugin joins two installs. hermes-agent.nousresearch.com/docs/user-guide/multi-connection-desktop
- **Grok Bot:** hosted; its apps are clients of one cloud computer each.
  docs.x.ai/grok-bot/deployment

## Recommended, in this order

1. **Phone and tablet:** the web UI installable on the home screen, with notifications for
   questions, approvals and finished work while it is closed (web push needs HTTPS, which
   Tailscale Serve gives). Before any native app. Done: BAZ-116.
2. **Other servers:** `bazilion node` on a server joins your Bazilion over Tailscale; Agents run
   commands and jobs there, and everything is still kept in one Bazilion.
3. **Installs talking:** Agents on one Bazilion send tasks to Agents on another; only if BAZ-109
   gives each person a Bazilion of their own.

## To decide

- Whether the installable web UI is enough on the phone, or a native app later.
- What a node offers: commands and jobs, the browser, files, Docker, a phone's camera and
  location (BAZ-093 had these); which Teams use which node; how its commands are approved.
- How a node joins: a device token from Setup → Access, or a pairing code. Pairing codes were
  removed in the November 2026 cleanup (BAZ-093 had nodes as "needs your word").
- Installs talking: an open protocol (A2A, as OpenClaw and Hermes) or Bazilion's own, and what
  one Bazilion may ask another.
- macOS as a node is an untested platform.
