---
"bazilion": patch
---

Fixed: a memory search hit's excerpt could show the note's front matter as it is written (`--- status: open ---`) when what was found was near the top of the note, or found by its meaning alone. The excerpt is now the note's text under its front matter, and its line is that text's, so `memory_read` reads on from it; a note that holds nothing but front matter shows its fields alone. `bazilion memory status` also says the models' sizes as Setup does, in thousands (334 MB, no longer 318.1 MiB).
