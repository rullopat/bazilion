---
"bazilion": minor
---

Added: **Agents upload files in the browser by themselves.** A page that wanted a file (an attachment, a picture, a document to import) needed you: an Agent could press the button, and the file dialog was yours to answer. With `browser_upload` an Agent gives the page one or more files of its workspace or uploads, in a file field or in the file dialog a button opens, which is answered for it and never shows. It works in an Agent's own browser, at any size, and in your Chrome through Bazilion's extension, which needs no update: there a call takes less than 50 MB, and the Agent is told when its files are larger. The page gets a copy made at that moment, never the file's path, so nothing an Agent in the Docker sandbox puts in the file's place afterwards is sent instead. An area that takes files only when they are dragged onto it is not served yet.
