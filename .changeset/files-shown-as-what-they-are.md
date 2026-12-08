---
"bazilion": minor
---

Added: **files shown as what they are, in Files and in the chat.** One viewer for every file, with **Download**: pictures, SVG included, as pictures (an SVG's scripts do not run); video and sound in a player, or a word that this browser cannot play the format; PDF pages drawn in the page, a tile showing the first and the viewer paging and zooming; Markdown rendered, with **Source** for its text, and a picture it names by a path shown by its words, not fetched; HTML in the sealed frame; text, code, JSON and CSV as text, read a part at a time (**Show more**); anything else its kind and size. Tiles in Files and in the chat show the same faces, each read only when it comes into sight.

Added: **the files you send are tiles in your message**, with the same faces, that open in the viewer and download again. **A path an Agent names in its reply** (`out/q3.csv`, a Markdown link, `/workspace/notes.md`) is a link that opens that file in the viewer when it is a file of the Agent's workspace or uploads; a link that leads out of them is not followed.

Changed: **saved results have no size limit.** They are files in the home (`results/`) instead of rows of the database, and `deliver_file` copies a file of any size a piece at a time; the limits of 25 MiB a file and 1 GiB in all are gone. Schema 16 moves every saved result out of the database when Bazilion starts; the upgrade keeps everything. Backups hold the files, and `bazilion uninstall` removes them. The API shows a file at `/api/results/:id/file`, whole or in parts, in place of `/preview`, `/media` and `/canvas`, and an Agent's own files at `/api/agents/:id/files`.
