---
"bazilion": patch
---

Searching Team memory finds notes for a question, not only for keywords. A search used to find only
the notes that held every one of its words, so an Agent that asked "what did we decide about the
launch date" was told there were no matches, and took it that nothing had been written down. Notes
that hold every word still come first; then come those that hold some of them, the rarer words
counting more. `memory_search` also says how it searches: it described itself as a substring
search, which it never was. The same search is under a Team's shared memory in the web UI and in
`bazilion memory search`.
