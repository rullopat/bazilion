---
"bazilion": minor
---

A script says what it is for. A script an Agent ran was one step, **Ran a script**, whatever it did. Agents are now asked to start each script with a one-line comment that says what it is for, and the step is captioned with it: **Ran the script** `Compare the three offers`. While it runs, the Agent's line in the list says which of its own calls the script is at: `running the script “Compare the three offers”, reading example.com`. A script without such a line is captioned with the tools it called, **Ran a script that called** `web_fetch ×3, memory_search`, and opened, a script's step lists its calls with what each worked on (`✓ web_fetch https://example.com/offers`). The comment is a few words the model writes with the script: it takes no request of its own, and it is not an argument of the tool, which the models that write a script as raw text could not give.
