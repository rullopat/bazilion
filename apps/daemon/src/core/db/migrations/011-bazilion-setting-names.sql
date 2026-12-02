-- 0.74.0: Bazilion's own settings are named BAZILION_…, like the rest, so that a variable of the
-- same name set for something else (another Telegram bot, a browser) is not taken for one. What
-- the home holds under the old names moves to the new ones. A secret's name is not part of its
-- encryption, so its envelope moves as it is.
UPDATE config SET key = 'BAZILION_' || key
WHERE key IN (
  'BROWSER_ENABLED', 'BROWSER_ATTACH', 'BROWSER_ATTACH_URL', 'BROWSER_HEADLESS',
  'BROWSER_ALLOW_PRIVATE_NETWORK', 'BROWSER_IDLE_MS', 'BROWSER_MAX_SESSIONS',
  'BROWSER_EXECUTABLE_PATH', 'TELEGRAM_CHAT_ID', 'BACKUP_SCHEDULE', 'BACKUP_DIR', 'BACKUP_KEEP',
  'BACKUP_RECIPIENT'
);
UPDATE secrets SET key = 'BAZILION_' || key
WHERE key IN (
  'TELEGRAM_BOT_TOKEN', 'BROWSER_ENABLED', 'BROWSER_ATTACH', 'BROWSER_ATTACH_URL',
  'BROWSER_HEADLESS', 'BROWSER_ALLOW_PRIVATE_NETWORK', 'BROWSER_IDLE_MS', 'BROWSER_MAX_SESSIONS',
  'BROWSER_EXECUTABLE_PATH', 'TELEGRAM_CHAT_ID', 'BACKUP_SCHEDULE', 'BACKUP_DIR', 'BACKUP_KEEP',
  'BACKUP_RECIPIENT'
);
