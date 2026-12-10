---
"bazilion": patch
---

A long group of steps no longer closes and opens again while an Agent works through it. Between
two steps none runs, while the Agent decides the next one, and a group of more than six steps
folded then, to open again at the next step. Now it stays open as long as the Agent is at it, and
folds to its line once the Agent writes or the turn ends. Shorter groups and groups with a failed
step stay open, as before.
