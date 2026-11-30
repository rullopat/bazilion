---
"bazilion": minor
---

**Backups on a schedule.** Bazilion makes the archive of `bazilion backup create` by itself, every day or every week, into a folder you name: the **Backup** card under **Setup → System**, or `bazilion config set BACKUP_DIR <folder>` and `BACKUP_SCHEDULE daily`. It keeps the newest seven unless `BACKUP_KEEP` says otherwise, encrypts them when `BACKUP_RECIPIENT` names an age recipient, and says on the System page and in `bazilion backup status` and `bazilion doctor` when one failed. The folder must be outside the Bazilion home and outside every project a Team links to. Off until you switch it on.
