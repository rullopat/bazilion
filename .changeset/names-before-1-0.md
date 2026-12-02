---
"bazilion": minor
---

**Names settled before 1.0: commands, flags and variables say what the web UI says.** Change your scripts and your environment once:
- `bazilion profile` is now `bazilion agent-template`, and `bazilion agent spawn --profile` is `--template`.
- `bazilion trigger` is now `bazilion schedule` (`add`, `list`, `edit`, `notify`, `enable`, `disable`, `rm`, `history`).
- `bazilion team user-md show|set|clear <team>` is now `bazilion team about-you show|set|clear <team>`, and the switch `bazilion team about-you <team> [on|off]` is `bazilion team about-you read <team> [on|off]`, as **About you in this Team** and **Read About you** in the web UI.
- `bazilion auth openai login|logout|status` is now `bazilion provider chatgpt login|logout|status`.
- The daemon's `HOST` and `PORT` are now `BAZILION_DAEMON_HOST` and `BAZILION_DAEMON_PORT`, and the web server's `WEB_HOST` and `WEB_PORT` are `BAZILION_HOST` and `BAZILION_PORT`, as the installer already named them: `bazilion serve` no longer takes a `PORT` or a `HOST` set in your shell for something else. `bazilion dashboard`, the Bazilion app and the Linux service set them from their flags.
- Bazilion's own settings are all named `BAZILION_…`: `BROWSER_*` is now `BAZILION_BROWSER_*`, `BACKUP_*` `BAZILION_BACKUP_*`, and `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` `BAZILION_TELEGRAM_BOT_TOKEN` and `BAZILION_TELEGRAM_CHAT_ID`, so that a variable set for another Telegram bot or another browser tool is not taken for Bazilion's. What your home stores moves to the new names by itself (schema 11); a value you set in the environment needs its new name. A Telegram bot token under its old name is still kept from the Agents' commands.
