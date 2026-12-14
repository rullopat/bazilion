---
"bazilion": patch
---

An Agent added by another Agent now has an identity: `agent_create` asks for its emoji, creature
and vibe, and Bazilion writes them into its IDENTITY.md with its name. Until now such Agents had
none, since they skip the first conversation that asks it: no emoji, nothing under their name. An
Agent spawned from a template no longer takes the name in the template's IDENTITY.md. A template
saved from an Agent kept that Agent's name, so every Agent spawned from it called itself the same
("Quill"), and teammates could no longer write to it by that name. Each now has its own name
there; the creature, vibe, emoji and avatar still come from the template.
