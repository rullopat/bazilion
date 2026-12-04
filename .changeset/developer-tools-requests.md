---
"bazilion": minor
---

**Developer tools: the requests sent to the model.** Turn on **Developer tools** under Setup → System (`BAZILION_RECORD_REQUESTS`) and Bazilion keeps each request an Agent's turn sends the model, with its conversation. **Requests to the model**, in the conversation's menu, shows them:
- **The bars**, one per request: the prompt tokens the provider read from its cache and those it processed, with a mark where a request did not start as the one before it did. A conversation whose every turn starts anew, as with #178, shows at a glance.
- **The list**: each request's model, tokens, time to the first token and in all, and where its start changed ("Changed at tools › schedule_add › description", with how much of it was kept).
- **One request in detail**: its tools, system prompt, messages and settings with their sizes and what changed since the request before, the value before and now where the start changed, and the body as sent, to copy or download.

`bazilion conversation requests list <agent> <conversation>`, `bazilion conversation requests show <agent> <conversation> <n>` (`--json`, `--body`) and `bazilion conversation requests rm <agent> <conversation>` show and delete the same. Recording is off by default, since it keeps about as much again as the conversations; the credentials Bazilion knows are left out of what it keeps, and backups leave the recorded requests out. Summaries made when a conversation is compacted are not recorded.

Fixed: **the bar above a conversation no longer breaks in a narrow column.** Beside the list and the side panel, a long Agent or Team name squeezed the Team to an empty pill, cut the model and the conversation's title to a letter or two, and pushed the side-panel button out of the bar. The bar now wraps by its own width: the Agent, its Team and the model come first, whole up to their limits, and the conversation menu with the panel button keeps room for the first words of the title, on a line of its own when there is not that much left.
