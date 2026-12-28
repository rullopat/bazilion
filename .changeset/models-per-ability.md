---
"bazilion": patch
---

Images, video, music and sound, transcription and speech each have a default model and a fallback, and an Agent template or an Agent can choose its own model and fallback, or none: on the ability's page in Setup, in the template's settings, in the Agent tab, or with `--ability images=<provider:model>` and `--ability-fallback` on `bazilion agent edit` and `bazilion agent-template`. The fallback steps in when a provider cannot take the request (a usage limit, no credit, an expired sign-in, an outage), not when it refuses what was asked for, and never once something was started. Web search takes a second backend the same way (`BAZILION_WEB_SEARCH_FALLBACK`), for every Agent.
