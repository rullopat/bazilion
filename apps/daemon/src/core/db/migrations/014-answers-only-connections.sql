-- 0.84.0: a connection can let its sender only answer (BAZ-125): one message for each message
-- the other end has sent it since. Every connection there is goes on allowing any message, as it
-- did. The columns stand before the tables' own constraints, which only a table made anew can
-- have. A Team's edge keeps since when it is one for answers only; a template's only that it is.
CREATE TABLE team_policy_edges_new (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  target TEXT NOT NULL,
  answers_only_since INTEGER,
  CHECK (source <> target),
  PRIMARY KEY (team_id, source, target)
);
INSERT INTO team_policy_edges_new (team_id, source, target)
  SELECT team_id, source, target FROM team_policy_edges;
DROP TABLE team_policy_edges;
ALTER TABLE team_policy_edges_new RENAME TO team_policy_edges;

CREATE TABLE team_template_edges_new (
  template_id TEXT NOT NULL REFERENCES team_templates(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  target TEXT NOT NULL,
  answers_only INTEGER NOT NULL DEFAULT 0 CHECK (answers_only IN (0, 1)),
  CHECK (source <> target),
  PRIMARY KEY (template_id, source, target)
);
INSERT INTO team_template_edges_new (template_id, source, target)
  SELECT template_id, source, target FROM team_template_edges;
DROP TABLE team_template_edges;
ALTER TABLE team_template_edges_new RENAME TO team_template_edges;

-- Whether a message was answered is asked at every answer along such a connection.
CREATE INDEX messages_answers ON messages(reply_to) WHERE reply_to IS NOT NULL;
