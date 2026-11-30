# Backup, restore and reset

## Back up

```sh
bazilion backup create                                # bazilion-backup-<date>.tar.gz
bazilion backup create ~/backups/home.tar.gz
bazilion backup create --recipient age1…              # encrypted to an age recipient (.age)
```

On the web, **Download backup** under **Setup → System** (`/config/system`) saves the same
archive, unencrypted.

The backup works while the daemon runs: the archive is a tar.gz of the home around an online,
integrity-checked SQLite snapshot, with the `auth.json` that snapshot goes with (the bootstrap
token may be replaced while the archive is still being read). Left out: browser profiles (they hold site logins), the qmd
search indexes (rebuilt from the memory notes), the databases kept from before upgrades
(`upgrades/`) and the pidfile. A Team registered with `--link`
is archived as the link only, not the project it points to: back that up yourself.

Without `--recipient` the archive is plaintext and holds every stored credential, together with
the `auth.json` that decrypts them. The CLI refuses to overwrite a file or to write inside the
home.

## Restore

```sh
bazilion backup restore bazilion-backup-2026-11-13.tar.gz
bazilion backup restore home.tar.gz.age --identity ~/.config/age/key.txt
bazilion backup restore home.tar.gz --home /srv/bazilion --force
```

Stop the daemon first: restore refuses while a daemon runs on the target home. It decrypts the
archive if needed, refuses paths that leave the home, special files and links that leave the
home (other than linked Teams), checks the database (integrity, a schema this release can open,
the `auth.json` pair) and only then swaps the restored home in. A non-empty target needs
`--force`, which deletes its current data. A backup from an earlier release, back to 0.26.0, is
restored as it is, and the daemon upgrades it when it next starts ([upgrades](upgrades.md)). A
backup from a later release is refused: restore it with that release.

A restored home is the home as it was when the backup was taken, access included: tokens and
browser sessions revoked after the backup are valid again, so revoke them again
(`bazilion token revoke`, `bazilion session revoke`). A bootstrap token replaced after the
backup is the old one again: replace it again (`bazilion token replace`). Follow-ups still waiting in the backup run
again. Restore only archives you trust: the configuration it brings (MCP server commands, skills,
Agent documents) runs as you.

## Reset and uninstall

```sh
bazilion uninstall                # asks once, then resets the home
bazilion uninstall --yes          # reset without asking
bazilion uninstall --yes --all    # also delete installed skills, then the emptied home
```

The reset deletes `bazilion.db` (and its journals), `auth.json`, `profiles/`, `agents/`, `teams/`,
`browsers/` and `upgrades/`, and keeps `skills/`; the next `bazilion serve` bootstraps a fresh
home. `--all` also deletes `skills/` and then the home directory, unless it holds files Bazilion
does not manage (they are listed and kept) or `BAZILION_HOME` is a symlink to it.

Uninstall refuses while the daemon runs, refuses your home directory itself, and refuses a
directory without `bazilion.db` that holds other files. Linked Team slots are unlinked; the
projects they point to are not touched. `--home <dir>` acts on another home.
