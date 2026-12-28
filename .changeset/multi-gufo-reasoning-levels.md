---
"bazilion": patch
---

Reasoning levels for multi-gufo's models. An Agent's reasoning level never reached a model of multi-gufo, which reasoned as its server does by default. Bazilion now reads from the server which levels each model has and sends the Agent's; the Reasoning menu of Agents and templates offers those levels, says which one a model uses in place of a level it lacks, and `bazilion provider models multi-gufo` lists them. A new choice, **Model's default** (`--reasoning default`), leaves it to a local model's server: the Agents and templates you have on multi-gufo are moved to it, so they go on reasoning as they did until you choose a level; the menu names the level it stands for when the server says it (multi-gufo 0.5.0). `max` is a new level above `xhigh`, for the models that have it.
