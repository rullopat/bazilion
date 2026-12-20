---
id: BAZ-127
title: "Setup → Models by what Agents can do"
status: done
created: 2026-12-08
shipped: 2026-12-08
release: v0.85.0
---

# BAZ-127 — Setup → Models by what Agents can do

## Outcome

Setup → Models listed the models at the top and their configuration at the bottom, which was
confusing, and providers give different abilities. The section is redone around what Agents can
do, and the redesign joined 1.0.

## As built

- **What your Agents can do** (`components/setup/AbilitiesCard.tsx`, `lib/abilities.ts`): one
  line per ability. Chat and Fallback draw how the Agents are spread over models, a bar and a
  row per model whose count opens the Agents' names. The API names them by id and name
  (`AgentRef`), since a name is unique only within a Team. Every other line names its model and
  account, or the accounts that could give it.
- **One chooser per ability** (`AbilityDialog.tsx`, `?ability=`). A way whose account is not
  connected offers to connect it; connecting comes back to the chooser with that way chosen, not
  yet saved (`back`, `route`). The fallback's chooser warns about a model on the same account,
  or one that reads text only, with how many Agents each concerns.
- **Accounts** (`AccountsSection.tsx`), a card each: state, Settings, a **Gives** row (filled
  while used from it) and its chat models with what each reads, reasoning, window (Set or
  Change) and who uses it.
- **An account to add** while abilities have none: those that turn on the most, ties included,
  never a fixed number of them.
- **Add a provider** says what each gives, with chips that narrow the list (`?gives=`).
- **What a provider gives** (`core/abilities.ts`) comes from `PROVIDERS` and the route tables,
  never from a second list. `bazilion provider list` shows it as a column; `config list` prints
  each ability's setting, the fallback's among them.

## Not in this story

- Media models per Agent: one choice for every Agent.
- Saying by hand that a model outside the catalog reads pictures: "not known", treated as text.

## Checks

Web tests of the lines, spreads, concerns and suggestions (`abilities.test.ts`). Browser tests:
a window set by hand on an account's model, a chooser that connects ElevenLabs and comes back
with it chosen, the speed of Add a provider's list, light and dark with axe and the keyboard
walk. The page's pictures taken again on Linux CI.
