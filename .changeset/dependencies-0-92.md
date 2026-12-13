---
"bazilion": patch
---

Bazilion's other dependencies are updated too. Among them, skills imported from a zip are read
with adm-zip 0.6.1, which fixes CVE-2026-39244: an archive that declared a huge size could make
Bazilion run out of memory.
