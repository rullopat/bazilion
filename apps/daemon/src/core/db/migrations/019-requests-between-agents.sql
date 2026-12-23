-- 0.99.0: a message between Agents has a state the daemon keeps (BAZ-151): waiting to be read,
-- being worked on by the turn that took it (`taken_by`, that turn's attempt), answered, ended
-- without an answer, failed (`state_reason` says why), withdrawn by its sender, or stopped by the
-- owner. A conversation that an Agent's request opened names that Agent and the exchange, whose
-- later messages go there too. A message read before counts as answered when one answered it,
-- as stopped when the owner stopped its exchange, else as ended; an unread one still waits.
ALTER TABLE messages ADD COLUMN state TEXT NOT NULL DEFAULT 'waiting'
  CHECK (state IN ('waiting','working','answered','ended','failed','withdrawn','stopped'));
ALTER TABLE messages ADD COLUMN state_reason TEXT;
ALTER TABLE messages ADD COLUMN state_at INTEGER;
ALTER TABLE messages ADD COLUMN taken_by TEXT;
UPDATE messages SET
  state = CASE
    WHEN read_at IS NULL THEN 'waiting'
    WHEN EXISTS (SELECT 1 FROM messages AS answer WHERE answer.reply_to = messages.id)
      THEN 'answered'
    WHEN EXISTS (SELECT 1 FROM agent_loop_break_events AS stop
                  WHERE stop.causal_chain_id = messages.causal_chain_id AND stop.reason = 'stopped')
      THEN 'stopped'
    ELSE 'ended'
  END,
  state_at = COALESCE(read_at, created_at);
CREATE INDEX messages_taken ON messages(taken_by) WHERE taken_by IS NOT NULL;
ALTER TABLE agent_conversations ADD COLUMN from_agent_id TEXT
  REFERENCES agents(id) ON DELETE SET NULL;
ALTER TABLE agent_conversations ADD COLUMN exchange_id TEXT;
CREATE UNIQUE INDEX agent_conversations_exchange
  ON agent_conversations(agent_id, exchange_id) WHERE exchange_id IS NOT NULL;
