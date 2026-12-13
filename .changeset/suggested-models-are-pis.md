---
"bazilion": patch
---

Connecting a provider ticks the model Pi itself uses by default for it, and on a first run that
model becomes the Default template's. Every hosted provider now suggests one: GPT-6.2 Sol for
ChatGPT and OpenAI, Claude Opus 5.5 for Anthropic (Claude Fable 5.2 and Haiku 5.5 before), Gemini
4 Argon for Google, Kimi K2.7 Code for OpenRouter (Claude Sonnet and Haiku before), and one for
each of the others, which suggested none, so `bazilion provider connect` no longer needs
`--models` for them. A second, cheaper model is no longer ticked: choose more on the same screen
or with `--models`. Providers and models already connected keep the models they have.
