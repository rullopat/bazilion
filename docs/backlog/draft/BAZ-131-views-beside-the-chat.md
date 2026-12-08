---
id: BAZ-131
title: "Views beside the chat: ones Bazilion ships, ones Agents make"
status: draft
created: 2026-12-08
release: later
---

# BAZ-131 — Views beside the chat: ones Bazilion ships, ones Agents make

## Outcome

Asked for on 2026-12-08: "agent views apart only chat, for when you have some specific
visualization or interaction needs: a dashboard, a coding environment, maybe drawing?" Some work
is better seen and handled as a board, a dashboard or a drawing than read in a conversation. A
view is a tab beside the chat in the workspace (`view=` in its query string), on the phone too.

## Views Bazilion ships

- **Coding:** Changes, the Team folder's files, the terminal (BAZ-132) and the preview of a
  server the Team runs, side by side.
- **Operations:** a Team's schedules on a calendar, their runs, failures and costs.
- **Whiteboard:** an `.excalidraw` file in the Team folder, drawn with Excalidraw (MIT). You and
  the Agent both edit it; the Agent reads and writes its shapes as JSON.

## Views an Agent makes

- **The page** is a file in the Agent's home (`views/<name>.html`), written with its file tools
  and pinned as a tab. It runs in the sealed frame of `canvas` (BAZ-097): its own origin, no
  network, no way to reach Bazilion.
- **One narrow bridge** (`postMessage`):
  - the view reads and watches the Agent's view data, a JSON store per Agent that the Agent
    sets with `view_data_set` and reads with `view_data_get`, also between turns, for example
    on each scheduled run;
  - your clicks are actions (`bazilion.act(name, payload)`) that reach the Agent as a message
    and wake it, as your work.
- **Examples:**
  - a review board of drafts with Approve, Edit and Reject;
  - a dashboard of what was posted and how it did;
  - a candidate pipeline by stage.

## How it relates

BAZ-111 (apps Agents make) gives Agents servers and databases of their own: full freedom, with a
running process to keep. Views are the sealed kind, safe by construction, and come first. An app
of BAZ-111 can later show as a view. Packages (BAZ-133) carry views to other homes.

## Not in this story

- Views that reach the network or another Agent's data.
- A view editor for the owner. You ask the Agent to change its view.

## Checks

- Web tests of the bridge: reads only the Agent's own data, an action becomes a message, nothing
  else answers.
- e2e: an Agent writes a board, a schedule updates its data, a click wakes the Agent.
- Sealed-frame tests that a view reaches no network, plus axe and the keyboard walk.
