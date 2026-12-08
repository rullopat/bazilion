---
"bazilion": patch
---

Fixed: **a reply the model's provider refused says why.** When a provider refused a reply (ChatGPT's weekly usage reached, a key refused, a provider down), the conversation said `This reply failed.` and nothing else once the turn was over, though the provider had said why. It now says which provider and model did not reply and what the provider said, the same way for every provider, with the way to choose another model for the Agent. The terminal, Telegram, your devices' notifications and a schedule's runs say it in one line: `ChatGPT (gpt-6.2-sol) did not reply: …`. A refusal the Agent got past by asking again is no longer shown, printed or sent to Telegram as an error, and `bazilion agent chat` no longer exits with 1 for it.
