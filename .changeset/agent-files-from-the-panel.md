---
"bazilion": minor
---

An Agent's SOUL.md and IDENTITY.md can be read and edited from its side panel: **Soul and
identity** opens them one at a time, as an Agent template's files are. From the CLI:
`bazilion agent file show|set|edit <agent> [SOUL.md|IDENTITY.md]`. The Agent keeps these files
up to date itself, so a save is refused when it changed the file since you opened it, and you can
load its version; nothing it wrote is lost. Until now an Agent's own files could be changed only by
asking it.
