# What grows in a Bazilion home

| Path | Holds | Grows with |
|------|-------|------------|
| `bazilion.db` | Agents, messages, the list of saved results, settings, encrypted secrets | Use |
| `results/` | Saved results' files | Deliveries |
| `agents/<id>/sessions/*.jsonl` | Conversation transcripts, tool output included | Turns |
| `agents/<id>/uploads/` | Files attached to chats | Attachments |
| `agents/<id>/requests/<conversation>/` | The requests sent to the model, each message and tool kept once | Turns, while [Developer tools](developer-tools.md) are on |
| `teams/<slug>/` | Team work tree and shared memory notes | The Agents' work |
| `profiles/`, `skills/` | Agent templates and installed skills | You |
| `browsers/<agent-id>/` | Managed browser profiles (cookies, logins) | Browsing |
| `agents/<id>/jobs/<job>/` | Each background job's `job.json` and its whole `output.log` | Background jobs |
| `upgrades/` | A copy of the database from before each upgrade that changed it, and the Agents' files from before 0.67.0 | Upgrades |

Conversations, messages and uploads are never pruned: they are the record. Finished follow-ups and
their attachments are deleted seven days after they end. Saved results are files under
`results/`, of any size; they do not expire, and deleting one (the Files view or
`bazilion result rm`) frees its share.

Inspect sizes with `du -sh ~/.bazilion/* ~/.bazilion/agents/*`, and the database with
`sqlite3 ~/.bazilion/bazilion.db "SELECT name, SUM(pgsize) FROM dbstat GROUP BY name ORDER BY 2 DESC"`.

To reclaim space: delete an Agent you no longer need (`bazilion agent rm`, which removes its
directory and sessions), reset its browser (`bazilion agent browser reset`), or delete results.
A conversation's recorded requests go with `bazilion conversation requests rm <agent> <id>`.
The memory search index, `memory/.index.sqlite` in the home, can be deleted while Bazilion is
stopped; the next start makes it again from the Markdown notes, and embeds them again. The models
in `models/` (up to 2.25 GB) go when Setup → Tools → Memory search is set to By their words. Do not delete session files by hand: the database still lists those conversations, and the
active one's next turn continues from its file.

Background jobs' folders and the copies in `upgrades/` are kept until you delete them: a job's
folder once it has ended, a copy once you no longer want to go back to the release before
([upgrades](upgrades.md)).

The daemon writes no log files of its own. It logs to stdout: under a service manager such as
systemd the journal holds and rotates the log. The Bazilion app on macOS writes it to
`~/Library/Logs/Bazilion/com.bazilion.dashboard.log`, which nothing rotates: empty it when it grows
(`: > ~/Library/Logs/Bazilion/com.bazilion.dashboard.log`).
