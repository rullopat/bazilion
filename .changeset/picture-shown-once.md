---
"bazilion": patch
---

A picture an Agent made is shown once. `image_generate` told the Agent only that the picture was
saved, not that it was already in the conversation, as video, music and speech do; an Agent then
showed it again with `deliver_file`, and the user saw the same picture twice.
