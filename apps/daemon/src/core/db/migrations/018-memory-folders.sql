-- 0.94.0: a folder of a Team's memory can say what it holds (BAZ-142), and every search hit in it
-- says so too. qmd keeps the descriptions in its index, which is made again from the notes; this
-- table is where they are kept.
CREATE TABLE memory_folders (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  -- The folder in the Team's memory, ending in `/` (`decisions/`); `/` alone is the whole memory.
  path TEXT NOT NULL,
  description TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (team_id, path)
);
