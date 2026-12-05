---
"bazilion": patch
---

Fixed: **a page fetched with a key no longer goes to Firecrawl.** When `web_fetch` with `headers` (an internal API, a `{{secret:…}}`) got back a short HTML page, such as a sign-in or error page, its address was sent to Firecrawl to be fetched again without the key: a third party told the address, and a credit spent on a page nobody could read. A fetch with headers now never falls back to Firecrawl; one without still does.

Fixed: **`deliver_file` sends the files Bazilion's own tools saved.** A page saved as a PDF, a download, a long page from `web_fetch` and a file an MCP tool returned are saved with the Agent's uploads, and the Agent is told that path, but `deliver_file` took files of the workspace alone and refused any absolute path, so the Agent had to copy the file first or give up. It now reads a file as the Agent's file tools do: in the workspace or the uploads, by the path a tool gave (`/inputs/…` and `/workspace/…` in Docker), with links and `..` leading anywhere else still refused.

Fixed: **a ChatGPT sign-in server that does not answer no longer holds up every ChatGPT call.** One token refresh serves every turn, search and picture that needs it, and it had no end of its own: a refresh left unanswered kept them all waiting for about five minutes, then failed them all. Now each stops waiting when it is stopped or past its own deadline, the refresh ends once none waits for it, and a refresh left unanswered for 45 seconds, what OpenAI's own Codex client allows one, ends with an error that says so, so the next call asks again.

Fixed: **an Agent's tabs in your Chrome stay open beside its own browser.** An Agent had one browser at a time: a conversation in your Chrome and another in its own browser closed each other's at every move between them, the Agent's tabs in your Chrome included. Both now stay open side by side. `BAZILION_BROWSER_MAX_SESSIONS` counts only the browsers Bazilion runs: a fifth Agent working in your Chrome no longer closed another Agent's tabs there, or was told that all 4 browser sessions were in use.

Fixed: **a pop-up whose page closed at once stays with the helper that opened it.** In an Agent's own browser, a pop-up whose opener closed before the pop-up was reported (a page that opens a window and closes itself) went to the Agent's own turns instead of the helper whose page opened it: the helper could not see it, and it stayed open after the helper ended. The browser now notes which tab opened which as each new tab appears, and such a pop-up goes to its helper, and closes with its tabs.
