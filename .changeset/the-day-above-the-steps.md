---
"bazilion": patch
---

Fixed: **the line that says the day stands above an Agent's steps.** A summarized conversation opens with what the summary kept, and when that starts with the Agent at work, the line (**Today**, a weekday, a date) stood under the first block of steps, between them and the words that followed. The same happened wherever a day started with steps. The line was put before the first message that has a time, and steps had none: they now have the time of the message that asked for them. This was a limit of 0.83.0.
