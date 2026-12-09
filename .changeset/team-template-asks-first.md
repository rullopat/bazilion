---
"bazilion": patch
---

Saving a Team as a template makes nothing until you say so. **Save as a template…** in a Team's settings now opens a page: each Agent keeps the Agent template it was spawned from, unless you choose a new one made from it, which the page shows to choose and change as an Agent's own save page does. Nothing is saved before **Save the Team template**, and then the Team template and the new Agent templates are made together, or none of them. `bazilion team-template save` makes a new Agent template only for the Agents named with `--new <agent>[=<id>],…` (`--keep` is gone). On both save pages every schedule shows its message, ticked or not, and who set it: you, or the Agent itself.
