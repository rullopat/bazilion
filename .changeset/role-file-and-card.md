---
"bazilion": minor
---

What an Agent does and the rules it keeps now live in their own file, `ROLE.md`, next to `SOUL.md` (who it is) and `IDENTITY.md` (its name and look). The Agents that can message it read `ROLE.md` and `IDENTITY.md` as its card with the new `agent_card` tool before asking it for something. An Agent of another Team reads only the role at the top. Nobody but the Agent reads `SOUL.md`. A role given when an Agent is added, and a rule you give it ("from now on…"), go to `ROLE.md`.

- At the first start, each Agent and template moves its role and its **How you work** rules from `SOUL.md` to `ROLE.md`. The rest stays, and each `SOUL.md` as it was is kept in `upgrades/role-files-<time>/`. A `SOUL.md` that is still the built-in one becomes the new built-in one, whose **Vibe** section is now called **Voice**.
- **Soul and identity** in an Agent's panel has a ROLE.md tab, and `bazilion agent file show|set|edit` takes `ROLE.md`.
- `bazilion agent card <agent>` shows what teammates and other Teams read.
- Agent templates have a ROLE.md, empty unless you write it. You can edit it on the template's page, set it with `bazilion agent-template create --role-file`, and it is taken along when an Agent is saved as a template.
- The content-team example installs its roles as `ROLE.md`.
