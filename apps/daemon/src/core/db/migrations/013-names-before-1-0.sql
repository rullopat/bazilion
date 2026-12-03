-- 0.77.0: the last names 1.0 keeps. Attention kinds say what the CLI and the web UI say (a
-- schedule, an exchange that was stopped); the browser Agents start in is a choice that can take
-- another value later (own or chrome); dangerous commands are set to `ask`, as they are labelled;
-- web search is BAZILION_WEB_SEARCH, as the other settings name what they choose. What the home
-- holds under the old names and values moves to the new ones.
UPDATE attention_acknowledgements SET source_kind = 'schedule_failure'
WHERE source_kind = 'trigger_failure';
UPDATE attention_acknowledgements SET source_kind = 'exchange_stopped'
WHERE source_kind = 'agent_loop_break';
UPDATE attention_notified SET source_kind = 'schedule_failure'
WHERE source_kind = 'trigger_failure';
UPDATE attention_notified SET source_kind = 'exchange_stopped'
WHERE source_kind = 'agent_loop_break';
UPDATE notification_settings SET kinds_json = replace(
  replace(kinds_json, '"trigger_failure"', '"schedule_failure"'),
  '"agent_loop_break"',
  '"exchange_stopped"'
);
-- What the setting took as off (anything else meant your Chrome).
UPDATE config SET
  key = 'BAZILION_BROWSER',
  value = CASE
    WHEN lower(trim(value)) IN ('', 'false', '0', 'no', 'off') THEN 'own'
    ELSE 'chrome'
  END
WHERE key = 'BAZILION_BROWSER_ATTACH';
UPDATE config SET value = 'ask' WHERE key = 'BAZILION_BASH_APPROVAL' AND value = 'dangerous';
UPDATE config SET key = 'BAZILION_WEB_SEARCH' WHERE key = 'BAZILION_WEB_SEARCH_ROUTE';
