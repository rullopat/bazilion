-- 0.70.0: About you belongs to the home and every Team reads it (BAZ-108). It starts from the
-- Default Team's USER.md, the one the owner meant every Team to follow; that Team's own notes
-- start empty, so its Agents are told what they were told before. Every other Team keeps its
-- text as its notes, and reads About you beside them.
CREATE TABLE about_you (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  text TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
INSERT INTO about_you (id, text, updated_at)
  SELECT 1, user_md, CAST(strftime('%s', 'now') AS INTEGER) * 1000 FROM teams
  WHERE id = 'default' AND trim(user_md) <> '';
UPDATE teams SET user_md = '' WHERE id = 'default' AND EXISTS (SELECT 1 FROM about_you);
-- Off for a Team that works for someone else: its Agents are told its own notes only.
ALTER TABLE teams ADD COLUMN reads_about_you INTEGER NOT NULL DEFAULT 1
  CHECK (reads_about_you IN (0, 1));
