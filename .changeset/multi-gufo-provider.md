---
"bazilion": minor
---

**multi-gufo, a local server for chat and media.** [multi-gufo](https://github.com/rullopat/multi-gufo) runs Gufo's models behind llama-swap at one address, and is now a provider of its own under **Add a provider** and **On this computer** (`127.0.0.1:9931` by default, a key only if llama-swap asks for one). Bazilion sorts its models by what its listing says each makes: Chat offers its chat models, the one named `chat` first, and **Images**, **Video**, **Music and sound**, **Speech** and **Transcription** each offer the models it lists for them, as `multi-gufo:<model>` (`bazilion config set BAZILION_IMAGE_MODEL multi-gufo:image`). Memory search by meaning can use its embedding model. A tool says when the model it calls is still loading, which takes from seconds to a few minutes, and no request has a time limit of its own. Its settings and `bazilion provider models multi-gufo` say which setting takes each of its other models.
