-- 0.89.0: an Agent template holds what an Agent has besides its files and skills (BAZ-140), so
-- that an Agent saved as a template is what it was: its reasoning level, its fallback model
-- (NULL for Setup's, `off` for none, or a `provider:model`) and its repeating schedules, which
-- every Agent spawned from it starts with. Existing templates reason at `medium`, as the Agents
-- they spawned did, take Setup's fallback and have no schedules.
ALTER TABLE profiles ADD COLUMN reasoning_level TEXT NOT NULL DEFAULT 'medium';
ALTER TABLE profiles ADD COLUMN fallback_model TEXT;
CREATE TABLE profile_triggers (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('interval','cron')),
  interval_sec INTEGER,
  cron_expr TEXT,
  message TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  notify INTEGER NOT NULL DEFAULT 1 CHECK (notify IN (0, 1)),
  created_at INTEGER NOT NULL
);
CREATE INDEX profile_triggers_profile ON profile_triggers(profile_id, created_at);
