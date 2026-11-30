---
id: BAZ-117
title: "Backups on a schedule"
status: done
created: 2026-11-30
shipped: 2026-11-30
release: v0.71.0
---

# BAZ-117 — Backups on a schedule

## Outcome

From the 1.0 epic ([BAZ-112](../draft/BAZ-112-bazilion-1-0.md), item 10), picked for 0.71.0 on
2026-11-30. A backup was made only by hand (`bazilion backup create`, or **Download backup**),
so a home that held real work had the backup of the day someone last thought of it.

## As built

- **Four settings**, on the **Backup** card under **Setup → System** and with
  `bazilion config set`: `BACKUP_SCHEDULE` (`off`, `daily`, `weekly`), `BACKUP_DIR` (a folder
  outside the home), `BACKUP_KEEP` (how many are kept, 7 unless said) and `BACKUP_RECIPIENT`
  (an age recipient; empty means plain).
- **The folder is the record:** a backup is due when the folder holds no scheduled archive, or
  its newest is a day (a week) old. Switching the schedule on makes the first one at once; a
  computer that slept catches up. No table, no stored last run.
- **The archive** is the one `backup create` downloads, written as
  `bazilion-scheduled-<UTC time>.tar.gz[.age]`, checked as it is written, renamed when whole,
  readable by the owner alone. Older ones beyond `BACKUP_KEEP` are then removed; nothing else in
  the folder is touched.
- **A failure** (folder gone, disk full) shows on the Backup and Health cards, in
  `bazilion backup status` and `bazilion doctor`, and is tried again at the next look.
- `bazilion backup status` prints the schedule, the archives and the next one.
- Guide: [backup](../../backup.md#on-a-schedule).

## Decided while building (not asked)

- Off by default: an upgrade starts writing no archives nobody asked for.
- No default folder; one inside the home, or in a project a Team links to, is refused.
- The daemon looks every ten minutes, so a failed run is tried again ten minutes later.
- A failed scheduled backup makes the health report not in order, so `bazilion doctor` exits 1.
- No time of day: the next backup is a period after the last.

## Limits

- Each archive holds the Team folders, so it can be large; a linked project is not in it.
- The archive is compressed in the daemon's own process, as the download is: a large home slows
  running turns while it is written.
- Plain unless `BACKUP_RECIPIENT` is set: each archive holds every saved credential.
- One file that cannot be read fails the whole run; two homes must not share a folder.
- Not tried on a real full disk or a network folder that drops.

## Not done

A backup before each update (the database is copied to `upgrades/` then), a time of day, a
destination that is not a folder, restoring from the web UI.
