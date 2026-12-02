---
"bazilion": patch
---

**⌘K straight after picking from a dropdown keeps Jump to's field.** The dropdown gave the focus back to itself a moment after it closed, so on a busy page what you typed next went to the dropdown instead of Jump to. It now leaves the focus where a dialog took it, as dialogs already did.
