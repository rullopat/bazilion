-- 0.86.0: a saved result's bytes are a file of the home, `results/<id>`, read in parts and of any
-- size (BAZ-129). Every result is kept: the bytes saved in the database until now wait in
-- agent_result_bytes, and the daemon writes each into its file when it starts, then drops it there.
CREATE TABLE agent_results_new (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  source_index INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_length INTEGER NOT NULL CHECK (byte_length >= 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  image_model TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (agent_id, session_id, tool_call_id, source_index)
);
INSERT INTO agent_results_new
  (id, team_id, agent_id, session_id, tool_call_id, source_index, name, mime_type, byte_length,
   sha256, image_model, created_at)
  SELECT id, team_id, agent_id, session_id, tool_call_id, source_index, name, mime_type,
    byte_length, sha256, image_model, created_at
  FROM agent_results;

CREATE TABLE agent_result_bytes (
  result_id TEXT PRIMARY KEY REFERENCES agent_results(id) ON DELETE CASCADE,
  bytes BLOB NOT NULL
);
INSERT INTO agent_result_bytes (result_id, bytes) SELECT id, bytes FROM agent_results;

DROP TABLE agent_results;
ALTER TABLE agent_results_new RENAME TO agent_results;
CREATE INDEX agent_results_team_time ON agent_results(team_id, created_at DESC, id DESC);
