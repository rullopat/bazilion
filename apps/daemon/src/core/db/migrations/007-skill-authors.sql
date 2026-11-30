-- 0.70.0: skills Agents write for themselves (BAZ-104). Who wrote a skill, when it was first
-- written and when it last changed; all null for an imported skill. The author's name is kept
-- beside its id, for when that Agent is gone.
ALTER TABLE skill_meta ADD COLUMN written_by TEXT;
ALTER TABLE skill_meta ADD COLUMN written_by_name TEXT;
ALTER TABLE skill_meta ADD COLUMN written_at INTEGER;
ALTER TABLE skill_meta ADD COLUMN changed_at INTEGER;
