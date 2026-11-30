-- 0.71.0: the browsers that get notifications while Bazilion is closed (BAZ-116). None yet: each
-- browser asks for them itself.
CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES web_sessions(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_sent_at INTEGER,
  last_error TEXT
);
CREATE INDEX push_subscriptions_session ON push_subscriptions(session_id);
