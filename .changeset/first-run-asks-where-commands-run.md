---
"bazilion": minor
---

**First run asks where commands run.** A new installation used to run its Agents' commands on your computer without having said so. After the provider is connected, the first-run page now asks: **On this computer** (as you, with nothing isolated) or **In a Docker container** (a fresh container without network for every command), with what Docker would meet on this computer. Nothing is chosen for you, and until it is said no Agent can be made: the API answers only the Setup routes, as before a provider works. From a terminal, `bazilion provider connect` says what is left and `bazilion config set BAZILION_BASH_SANDBOX docker` (or `off`) answers it. A home that already has Agents is not asked and goes on as it is. A new **Security** guide, linked from the question, says what Bazilion protects and what it does not.
