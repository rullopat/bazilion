-- 0.104.0: turns that last (BAZ-161, BAZ-162). The turns that run are written down, so that a
-- start finds the ones a stop of the daemon cut short and goes on with them; and what an Agent
-- asked the owner (a command or a tool to allow, a question, something to do, a secret) is kept
-- until it is answered, a restart included. Both tables start empty: a turn that ran and a card
-- that waited before this release ended with the daemon that had them.
CREATE TABLE running_turns (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  request_json TEXT NOT NULL,
  resumed INTEGER NOT NULL DEFAULT 0 CHECK (resumed IN (0, 1)),
  progressed INTEGER NOT NULL DEFAULT 0 CHECK (progressed IN (0, 1)),
  steps_json TEXT NOT NULL DEFAULT '[]',
  cut_json TEXT NOT NULL DEFAULT '[]',
  started_at INTEGER NOT NULL
);
CREATE INDEX running_turns_agent ON running_turns(agent_id);
CREATE TABLE waiting_asks (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('approval','question')),
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  ask_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX waiting_asks_agent ON waiting_asks(agent_id, created_at);
