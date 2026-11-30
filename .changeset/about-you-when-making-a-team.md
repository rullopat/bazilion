---
"bazilion": patch
---

**Making a Team asks whether it reads About you.** The switch could be set only after a Team was made, so a Team for someone else's work was told About you until you opened its card. **Create a Team** now has **Read About you**, on unless you turn it off, and `bazilion team add` takes `--no-about-you`. A Team template keeps the switch: saved from a Team it is as that Team is, its page has it, and a Team made from it starts that way; the dialog that uses a template, and `bazilion team-template spawn --about-you` or `--no-about-you`, say otherwise for one Team. The templates there are go on making Teams that read About you, and a template replaced by a document that does not say keeps its switch. Against a daemon from before 0.70.1, the CLI turns the switch off itself after making the Team, or says that it could not. The database moves to schema 8.
