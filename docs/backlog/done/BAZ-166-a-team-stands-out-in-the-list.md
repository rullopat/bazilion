---
id: BAZ-166
title: "A Team stands out in the list"
status: done
created: 2027-01-01
release: v0.106.0
---

# BAZ-166 — A Team stands out in the list

## Outcome

Since the denser look of 0.100.0 a Team's line in the left list was hard to tell from the
Agents under it: the same size and weight of text, a lighter colour, the same indent, and
hardly any room between one Team's last Agent and the next Team. A folded Team read as an
Agent without a picture. Now a Team is a band, and an Agent is a row under it.

## As built

- **A band in the page's colour** behind every Team's line, rounded as everything that names a
  Team is: cream on the white list, and the darker ground on the dark one. An Agent's row has no
  ground of its own unless it is the open one.
- **The name in bold**, in the text's full colour: it was lighter than the Agents' names.
- **Room above each Team**, so that a Team and its Agents read as one group. The rows keep their
  height and their indent: the list holds as many Agents as before, less a few pixels a Team.
- **Which Team you are in:** the band of the Team in view has an outline; while the Team's own
  page is open it is tinted as an open Agent's row is, since then it is the thing that is open.
- Nothing else moves: the arrow that folds, the count or what its Agents are doing on the
  right, the grip and the menu that show when the line is pointed at.

**Not in this story:** the narrow list beside a full-width view, which already sets a Team
apart (a rule and its name in capitals); Manage's lists.

## Limits

- The band is told from the list by its colour alone in the light theme, by a small step (cream
  on white): the bold name and the room above carry it where a screen shows the two alike.

## Checks

- `e2e/web-teams.e2e.test.ts`: light and dark, a Team's line has the page's ground, which the
  list has not, and a heavier name than an Agent's, at the height it had; the Team in view has
  the outline and no other; its own page open draws it as an open Agent's row; its name opens
  it and its arrow folds its Agents.
- `e2e/web-accessibility.e2e.test.ts`: the contrast of the band's text in each of those states
  (axe), light and dark.
- `e2e/pictures.e2e.test.ts`: every picture with the list is a new reference, taken on Linux in
  CI (`pnpm pictures:accept`).
