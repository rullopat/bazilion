---
"bazilion": minor
---

A Team's memory is kept in Bazilion's home (`~/.bazilion/memory/<team>/`), no longer in a
`memory/` folder in the Team's folder. For a Team linked to a project, that folder was inside the
project: its Git repository took the notes and their search index along, and backups, which keep
a linked Team as the link, held neither. Now every backup holds every Team's notes, a deleted
Team takes its memory with it, and Changes shows a project's own `memory/` folder like any other.

The first time 0.92.0 starts, it moves each Team's `memory/` folder into the home; Teams linked to
one project each get its notes. A folder that holds other files too stays where it is: its notes
are copied and the search index is removed. If your project's repository tracked `memory/`,
commit its removal. A Team whose project is not there then is moved at a later start, once it is.
From then on a `memory/` folder in a project is the project's own, and Bazilion leaves it alone.
In the Docker sandbox, commands read the notes at `/memory` instead of `/workspace/memory`.

Bazilion also builds a Team's memory search index when it starts, for a Team that has none (after
the move, or a backup restored, which leaves the index out), before any turn runs: Agents that
first searched or wrote at the same moment could fail with "database is locked".
