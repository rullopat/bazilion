---
id: BAZ-136
title: "Events out to other software, wakes in from it"
status: draft
created: 2026-12-08
release: later
---

# BAZ-136 — Events out to other software, wakes in from it

## Outcome

Part of BAZ-134 (asked for on 2026-12-08). Software connected to Bazilion has to know when
something happens without asking all the time. It also has to start work when something happens
on its side: a new lead in a CRM, an order, a ticket.

## Scope

- **Out: webhooks**, set in Setup → Access and with `bazilion webhook add <url> --events …`:
  - **events:** a reply ended, a file delivered, a question asked, an Agent waiting, a schedule
    failed, Attention raised;
  - **signed** with the webhook's own secret (HMAC), and tried again with growing pauses;
  - **a delivery log** per webhook, with the last failures.
- **Out: a stream.** `GET /api/v1/events` (server-sent events) carries the same events, for
  software that holds a connection.
- **In: a wake address per Agent**, `POST /hooks/<agent>/<secret>`, made and revoked on the
  Agent tab and with `bazilion agent hook`:
  - its JSON becomes a message to the Agent, as an inbox wake, marked with the hook's name;
  - it is quiet unless the hook is set to tell you, as a schedule is.
- **Under the promise** with `/api/v1` (BAZ-135): the events and their fields.

## To decide

- **Wakes from the internet.** A web service (a CRM in the cloud, GitHub, Stripe) can reach a
  Bazilion only from outside. Bazilion refuses all that comes through Tailscale Funnel today.
  The choice:
  - let `/hooks/` alone through Funnel;
  - or have the customer's own software on the tailnet pass them on, so Bazilion stays closed.
- Whether a webhook's address goes through the fetch guard that Agents' fetches use. The owner
  set it, as with an MCP address.

## Checks

- Daemon tests: signing, trying again, the log, a revoked hook refused, a wake that becomes a
  message.
- e2e: a stand-in receiver gets a reply's event, and a hook wakes an Agent that answers.
