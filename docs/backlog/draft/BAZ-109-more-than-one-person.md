---
id: BAZ-109
title: "More than one person"
status: draft
created: 2026-11-29
release: later
---

# BAZ-109 — More than one person

## Outcome

Asked for on 2026-11-29: "At the moment Bazilion is very personal, it cannot really be used by a
team (for example, me and my wife for something related to our company)." Two or more people
work with the same Agents, each known by name, each seeing what is theirs to see.

## Today

- One owner: every token (Setup → Access) has full access and does not say whose it is. Token
  scopes were removed in the November 2026 cleanup.
- Telegram: the owner can `/allow` people, who chat, answer questions and run commands; only the
  owner allows people and decides on waiting commands. The Agent is not told who wrote.
- Anyone with access drives Agents with the daemon user's rights.

## Elsewhere (researched 2026-11-29)

- **OpenClaw:** "one trust boundary per gateway – a single operator or a mutually trusting team";
  distrustful users need two. People have profiles (name, own USER.md and skills) and sign
  in through GitHub; roles limit the agents and sessions they see; approvals go to whoever
  started the session; DMs are apart per person only with `session.dmScope`. "Usability
  features, not security boundaries". docs.openclaw.ai/start/multiplayer.md
- **Hermes:** "single-tenant… Profiles are not tenants". Allowlists; shared sessions prefix
  "[sender name]"; one USER.md for all; anyone allowed can have the agent read anyone's chats.
- **Grok Bot:** Team Bots with Owner, Manager and Collaborator; each person's chat is private;
  team memory is shared, and what a Collaborator teaches needs approval. Cloud only: "a Bot that
  runs on your own computer stays personal". docs.x.ai/grok-bot/team-bots

## Recommended

People who trust each other, on one Bazilion, as OpenClaw does:
1. **People:** a name, their sign-ins (device tokens, a Telegram account), their own About you
   (BAZ-108, one per person).
2. **Who is speaking:** each message records its sender; the Agent is told who is talking and
   gets that person's About you; conversations show the name.
3. **Owner and member:** the owner has Setup, tokens, people and approvals of dangerous commands;
   a member works with the Agents of the Teams shared with them.

Not privacy between people: Agents run commands as the daemon's user and read the Team folder and
memory, so Docker first; real separation is a Bazilion each (BAZ-110). A schema change, with a
migration that makes the owner the first person; CLI and web UI both.

## To decide

- **One Bazilion with people (recommended), a Bazilion each that talk to each other, or both.**
- Roles: owner and member only, or a member who manages a Team's Agents too.
- An Agent's conversations: each person's own (Grok Bot) or visible to everyone (Hermes).
- Who approves a member's dangerous command: the owner, the person who asked, or either.
- Sign-in: a device token per person, or the tailnet's identity that Tailscale Serve passes on.
- Telegram: allowed users tied to people; the group's topics stay readable by every member.
- Roles bring back something like the removed token scopes: confirm.
