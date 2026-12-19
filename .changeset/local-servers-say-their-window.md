---
"bazilion": patch
---

Fixed: a model on a local server no longer needs its context window set by hand. Bazilion reads the window llama.cpp gives each request (its properties, also on a server of several models), where it looked for one llama.cpp's model listing does not state. LM Studio and Ollama say it once the model is loaded, so a turn on a model they have not loaded yet has the server load it first, as the turn's own request would, and reads the window then. The Models page loads nothing: such a model's row says its window comes from the server once a turn loads the model.
