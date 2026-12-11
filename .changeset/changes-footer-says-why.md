---
"bazilion": patch
---

Changes no longer says "Not shown: 3 excluded" under three files it lists. It says which listed
files show no content and why ("3 files belong to the Team's memory: their content is not shown",
or a name that looks like a credential), and counts the new files with such names that it leaves
out. `bazilion team review show` prints the same notes.
