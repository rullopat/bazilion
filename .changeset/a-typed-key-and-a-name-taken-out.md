---
"bazilion": patch
---

A local model server that asks for an API key is connected from the web form. The form left a key typed under **More settings** out of the request that reads the server's list, so the list stayed empty and **Connect** could not be pressed: the key had to be saved from a terminal first. The list is read with the key as soon as it is typed, and nothing is saved until you connect. A server that answers and refuses its list is said to ask for a key, or not to take the one it was sent, in place of "Nothing answers … switch its server on": in the form, which then shows the key's field, on the server's page, and by `bazilion provider models <id> --all`. A key saved under **Settings** on that page has the list asked for again.

A chat model taken out of Chat is not in use at once. A connected server's page went by the list it read at the last **Refresh** for what is in Chat, so a model taken out afterwards still counted as in use and was not offered again until the next one. What is in Chat is what the page shows in Chat, and **Refresh** reads that again with the list, so what a terminal changed meanwhile is said too.
