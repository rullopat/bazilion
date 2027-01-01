# Saved results

When an Agent delivers a file (`deliver_file`), generates an image
([`image_generate`](image-generation.md)), a video or a sound ([video and sound](video-and-sound.md)),
speech ([`speak`](speech.md)), a picture as SVG
([`picture_to_svg`](more-kinds-of-models.md)) or a page (`canvas`), the daemon saves a copy in the home
(`results/<id>`, recorded in the database). That copy is a result: it stays downloadable after the
turn, a reload or a restart, and changing or deleting the workspace file does not change it.
`deliver_file` copies a file of any size a piece at a time, as it is when the tool reads it.

## Find, view and download

- **Chat:** the file appears where it was delivered: a picture as a picture, a video or a sound
  with a player, an HTML page in a sealed frame (see below), a PDF or a text by its start, each
  with **Open** for the viewer and **Download**. A picture opens the viewer too; a file's name
  leads to it under Files.
- **Web:** the **Files** tab of the side panel lists the Team's results, newest first, for the
  whole Team, the open Agent or the conversation on screen. The Files view is the gallery: filter
  by Agent and by kind (pictures, video, audio, documents), open a file for its details (who
  delivered it, when, its checksum) with **View** for the viewer, put two side by side, delete
  one, or open the conversation it came from. **Download all** saves the listed files as one zip.
- **CLI:** `bazilion agent chat` saves delivered files into the current directory, never over an
  existing file. Otherwise:

  ```sh
  bazilion result list --team my-team [--agent <agent-id>] [--conversation <id>] [--json]
  bazilion result show <result-id>
  bazilion result download <result-id> --output ./report.pdf   # never overwrites
  bazilion result download --team my-team --output ./files.zip  # or --agent, --conversation
  bazilion result rm <result-id> --yes
  ```

- **Telegram:** a bound Agent's files are sent to its topic: an MP4 as a video, speech as a voice
  note, an MP3 or M4A as audio, anything else as a document. A file over the 50 MB a bot may send
  is named in the topic and stays under Files.

## The viewer

Every file shows the same way wherever it is: on a tile by its face, and at full size in the
viewer, with **Download**. What it is shown as goes by its type, or by its name when it was
delivered without one; never by its size.

The viewer is as large as the window, but for a margin (none on a phone), and **Full screen**
gives it the whole screen where the browser can. **Previous** and **Next**, or ← and →, go to the
files beside it, with where it is among them (`3 of 7`): in a conversation, the files it shows
in order (delivered, sent, and named by a reply), an earlier one's too; in Files, the gallery as
it is filtered, and **Close** leaves its choice on the file shown last. A PDF keeps its own
**Previous page** and **Next page**. Pictures, PDFs and texts zoom: a picture from its size
fitted to the window, a PDF from the width, a text from its own size; the percentage puts it
back. The address names the file (`shown`, or `path` for a file of the Agent's), so a link
opens it and Back closes it.

- **Pictures** (PNG, JPEG, GIF, WebP, AVIF, BMP, icons and SVG) are drawn as images, which run
  nothing: an SVG's scripts do not run.
- **Video and sound** play in the page, which asks the daemon for parts of the file as you seek.
  A format the browser does not play says so and offers the download.
- **PDF**: pages are drawn in the page by pdf.js, each while it is in sight. A tile shows the top
  of the first page; the viewer pages and zooms. pdf.js runs nothing of a PDF's own and fetches
  nothing but the PDF: a PDF that relies on fonts it does not carry is drawn with the browser's,
  and pictures in JPEG 2000 are not drawn.
- **Markdown** is rendered as chat messages are; **Preview** and **Source** switch to its text
  and back, the one shown marked. A picture it names
  by a path or an address is not fetched; its alt text shows instead, or its file's name. Nothing
  else in it loads by itself either: no media, no styles.
- **HTML** pages show in the sealed frame (below).
- **Text**: code, JSON, CSV, logs and any file whose name says text, as text. A long one is read
  in parts: **Show more** reads the next.
- **Anything else** shows its kind and size, to download.

A text's tile shows its first lines, a PDF's its first page, a video's a still: each is read when
the tile comes into sight, and only as much as it shows.

The files you send are in your message as tiles with the same faces: each opens in the viewer and
downloads again. A path an Agent names in its reply (`out/q3.csv`, `[the report](report.pdf)`,
`/workspace/notes.md`) is a link to the viewer when it is a file of its workspace or uploads; the
daemon finds it as the Agent's file tools do, and a link that leads out of them is nothing.

An HTML page shows in a sealed frame, with a button for full size: it runs its own scripts and
styles but has no network, no forms or pop-ups, and no way to reach the page around it or
Bazilion (a sandbox without same-origin, under a policy of its own). A page that loads a library
from a CDN does not work there; it still downloads as it is. The daemon sends a page and any text
as inert text, with a policy that forbids everything, so that no file runs at its own address.

In a zip, files keep their names; a second file of the same name becomes `name (2).ext`. The zip
is not compressed.

## Limits and lifetime

- No size limit: a delivery fails only when the disk has no room for it.
- Results do not expire. Deleting a result removes it for good. A result outlives the Agent that
  made it and is removed with its Team; uninstall removes them with the database. Backups include
  them: a result removed while a backup is taken keeps its file until the backup is done.

## API

| Route | |
| --- | --- |
| `GET /api/results?teamId=…&agentId=…&conversationId=…&limit=…&offset=…` | List, newest first; `agentId` may be a prefix or a name, or the id of an Agent deleted since |
| `GET /api/results/archive?teamId=…` (or `agentId`, `conversationId`) | The matching files as one zip, each read a piece at a time (413 above the 4 GiB a zip holds) |
| `GET /api/results/:id` | Metadata |
| `GET /api/results/:id/download` | The file, as an attachment |
| `GET /api/results/:id/file` | The file to show: pictures, video, sound and PDF as themselves, text and pages as plain text, anything else as bytes; whole, or in parts with `Range` |
| `DELETE /api/results/:id` | Delete |
| `GET /api/agents/:id/files?path=…` | A file of the Agent's, by the path it was named by: its name, size and type (404 outside its workspace and uploads) |
| `GET /api/agents/:id/files/content?path=…` | That file to show, as `/file` above |
| `GET /api/agents/:id/files/download?path=…` | That file, as an attachment |
