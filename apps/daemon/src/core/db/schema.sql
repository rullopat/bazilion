-- Bazilion database schema, whole: a fresh home gets this file in one transaction. An existing
-- home is brought to it by migrations/ (see schema.ts). A change here comes with the migration
-- that makes it, numbered after the last one; a test checks that the migrations give this file.

-- Core entities: Teams, Profiles, Agents and installed skills
CREATE TABLE teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  user_md TEXT NOT NULL DEFAULT '',
  -- open: Team members may message each other freely; restricted: only along allow edges.
  policy_mode TEXT NOT NULL DEFAULT 'open' CHECK (policy_mode IN ('open', 'restricted')),
  created_at INTEGER NOT NULL,
  telegram_icon_color INTEGER,
  telegram_topic_name_format TEXT,
  -- Where the Team stands in the workspace's list (0 first); set by the owner since 0.65.0.
  position INTEGER NOT NULL DEFAULT 0,
  -- Off for a Team that works for someone else: its Agents are told its own notes only.
  reads_about_you INTEGER NOT NULL DEFAULT 1 CHECK (reads_about_you IN (0, 1))
);
-- About you: what every Team's Agents are told about the owner, beside the Team's own user_md.
-- One row at most; none until something is written.
CREATE TABLE about_you (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  text TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
-- What a folder of a Team's memory holds (0.94.0): given with every search hit in it.
CREATE TABLE memory_folders (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  -- The folder in the Team's memory, ending in `/` (`decisions/`); `/` alone is the whole memory.
  path TEXT NOT NULL,
  description TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (team_id, path)
);
CREATE TABLE profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  default_model TEXT NOT NULL,
  skills_mode TEXT NOT NULL DEFAULT 'selected' CHECK (skills_mode IN ('all','selected')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- What its Agents start with besides files and skills (BAZ-140, 0.89.0): the reasoning level,
  -- and the fallback model (`provider:model`, `off` for none, or NULL for Setup's).
  reasoning_level TEXT NOT NULL DEFAULT 'medium',
  fallback_model TEXT
);
CREATE TABLE profile_default_skills (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  skill_name TEXT NOT NULL,
  PRIMARY KEY (profile_id, skill_name)
);
-- The repeating schedules a template gives every Agent it spawns (BAZ-140, 0.89.0): copied into
-- agent_triggers at spawn. A one-time schedule is tied to its date and has no place here.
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
-- The model and the fallback a template chooses for an ability other than chat (0.99.4; five more
-- abilities in 0.107.0): a `provider:model`, `off` for none, or NULL to follow Setup. Its Agents
-- follow it until they choose for themselves.
CREATE TABLE profile_ability_models (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  ability TEXT NOT NULL
    CHECK (ability IN ('images','video','audio','speech','transcription',
      'voice-design','voice-cloning','svg','decisions','moderation')),
  model TEXT,
  fallback_model TEXT,
  PRIMARY KEY (profile_id, ability)
);
CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id),
  name TEXT NOT NULL,
  model_override TEXT,
  status TEXT NOT NULL CHECK (status IN ('idle','archived')),
  reasoning_level TEXT NOT NULL DEFAULT 'medium',
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
  created_at INTEGER NOT NULL,
  archived_at INTEGER,
  telegram_topic_id INTEGER,
  telegram_icon_emoji TEXT,
  telegram_mirror_mode TEXT NOT NULL DEFAULT 'minimal'
    CHECK (telegram_mirror_mode IN ('minimal','verbose')),
  -- Where the Agent stands in its Team's list (0 first); set by the owner since 0.65.0.
  position INTEGER NOT NULL DEFAULT 0,
  -- The model that takes a turn over when a provider refuses a reply (BAZ-128, 0.85.0): a
  -- `provider:model`, `off` for none, or NULL for Setup's.
  fallback_model TEXT
);
CREATE UNIQUE INDEX idx_agents_telegram_topic_id
  ON agents(telegram_topic_id) WHERE telegram_topic_id IS NOT NULL;
-- The same for one Agent (0.99.4); NULL follows its template.
CREATE TABLE agent_ability_models (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  ability TEXT NOT NULL
    CHECK (ability IN ('images','video','audio','speech','transcription',
      'voice-design','voice-cloning','svg','decisions','moderation')),
  model TEXT,
  fallback_model TEXT,
  PRIMARY KEY (agent_id, ability)
);
CREATE TABLE agent_skills (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  skill_name TEXT NOT NULL,
  attached_at INTEGER NOT NULL,
  PRIMARY KEY (agent_id, skill_name)
);
CREATE TABLE skill_meta (
  name TEXT PRIMARY KEY,
  source TEXT,
  imported_at INTEGER,
  -- A skill an Agent wrote for itself: the Agent (its name kept for when it is gone), when it
  -- first wrote the skill and when the skill last changed. Null for an imported skill.
  written_by TEXT,
  written_by_name TEXT,
  written_at INTEGER,
  changed_at INTEGER
);

-- Bootstrap and device credentials (full access, optional expiry) and browser sessions
CREATE TABLE web_tokens (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('bootstrap','device')),
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  expires_at INTEGER,
  revoked_at INTEGER
);
-- A session expires once unused for its sliding lifetime; revoking deletes the row.
CREATE TABLE web_sessions (
  id TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL UNIQUE,
  csrf_hash TEXT NOT NULL,
  token_id TEXT NOT NULL REFERENCES web_tokens(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
-- The browsers that get notifications while Bazilion is closed (web push, BAZ-116). One belongs
-- to the browser session that asked for it and goes with it: a browser that is logged out, or
-- whose token is revoked, is sent nothing more.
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

-- Providers, encrypted secrets and plaintext configuration
CREATE TABLE provider_models (
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (provider, model)
);
CREATE TABLE provider_state (
  provider_id TEXT NOT NULL PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE secrets (
  key TEXT PRIMARY KEY,
  envelope TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Telegram access control
CREATE TABLE telegram_allowed_users (
  user_id INTEGER PRIMARY KEY,
  username TEXT,
  label TEXT,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','member')),
  added_at INTEGER NOT NULL
);
CREATE TABLE telegram_pairing_challenge (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  digest TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- MCP servers
CREATE TABLE mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  transport TEXT NOT NULL CHECK (transport IN ('stdio','http')),
  command TEXT,
  args TEXT NOT NULL DEFAULT '[]',
  url TEXT,
  has_auth INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Conversations: metadata only, the transcript stays in Pi's session file <id>.jsonl
CREATE TABLE agent_conversations (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- Opened by a request of this Agent (BAZ-151), for the exchange whose messages go there.
  from_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
  exchange_id TEXT,
  UNIQUE (agent_id, id)
);
CREATE INDEX agent_conversations_agent_time
  ON agent_conversations(agent_id, created_at DESC, id);
CREATE UNIQUE INDEX agent_conversations_exchange
  ON agent_conversations(agent_id, exchange_id) WHERE exchange_id IS NOT NULL;
CREATE TABLE agent_conversation_selection (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  FOREIGN KEY (agent_id, conversation_id) REFERENCES agent_conversations(agent_id, id)
);

-- Mailbox and loop breaker
CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  from_agent_id TEXT NOT NULL REFERENCES agents(id),
  to_agent_id TEXT NOT NULL REFERENCES agents(id),
  reply_to TEXT REFERENCES messages(id),
  causal_chain_id TEXT NOT NULL,
  causal_hop INTEGER NOT NULL DEFAULT 0 CHECK (causal_hop >= 0),
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at INTEGER,
  -- The conversation of the sender's turn it was sent from (a helper's: the one it was started
  -- from); null when no turn sent it. A reply to it is handled in that conversation.
  conversation_id TEXT,
  -- Where it is (BAZ-151), kept by the daemon: waiting to be read, being worked on by the turn
  -- that took it (`taken_by`, the turn's attempt), answered, ended without an answer, failed
  -- (`state_reason` says why), withdrawn by its sender or stopped by the owner.
  state TEXT NOT NULL DEFAULT 'waiting'
    CHECK (state IN ('waiting','working','answered','ended','failed','withdrawn','stopped')),
  state_reason TEXT,
  state_at INTEGER,
  taken_by TEXT
);
CREATE INDEX messages_to_unread ON messages(to_agent_id) WHERE read_at IS NULL;
CREATE INDEX messages_taken ON messages(taken_by) WHERE taken_by IS NOT NULL;
-- Whether a message was answered, which a connection for answers only asks at every answer.
CREATE INDEX messages_answers ON messages(reply_to) WHERE reply_to IS NOT NULL;
CREATE TABLE agent_loop_break_events (
  id TEXT PRIMARY KEY,
  causal_chain_id TEXT NOT NULL,
  parent_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  from_agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  to_agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  source_team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  target_team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  attempted_hop INTEGER NOT NULL CHECK (attempted_hop >= 0),
  max_hops INTEGER NOT NULL CHECK (max_hops >= 0),
  reason TEXT NOT NULL,
  origin TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX agent_loop_break_events_agent_time
  ON agent_loop_break_events(from_agent_id, to_agent_id, created_at DESC);

-- Scheduled triggers and their run history (one row per occurrence, run at most once)
CREATE TABLE agent_triggers (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('interval','cron','once')),
  interval_sec INTEGER,
  cron_expr TEXT,
  -- kind 'once': when it runs.
  run_at INTEGER,
  message TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_fired_at INTEGER,
  created_at INTEGER NOT NULL,
  -- The conversation it runs in; null means the Agent's selected one.
  conversation_id TEXT,
  -- Who set it: the owner, or the Agent itself (schedule_add).
  set_by TEXT NOT NULL DEFAULT 'owner' CHECK (set_by IN ('owner','agent')),
  -- The end of a run is told to the owner's devices, as the end of a turn of theirs is.
  notify INTEGER NOT NULL DEFAULT 1 CHECK (notify IN (0, 1))
);
CREATE INDEX agent_triggers_agent ON agent_triggers(agent_id);
CREATE INDEX agent_triggers_enabled ON agent_triggers(enabled) WHERE enabled = 1;
CREATE TABLE trigger_dispatches (
  id TEXT PRIMARY KEY,
  trigger_id TEXT NOT NULL REFERENCES agent_triggers(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  scheduled_at INTEGER NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('pending','running','succeeded','failed','cancelled')),
  started_at INTEGER,
  finished_at INTEGER,
  error TEXT,
  UNIQUE (trigger_id, scheduled_at),
  FOREIGN KEY (agent_id, conversation_id) REFERENCES agent_conversations(agent_id, id)
);
CREATE INDEX trigger_dispatches_status ON trigger_dispatches(status, scheduled_at);

-- Team templates and Team Policy
-- An edge endpoint is a member Agent id (a slot position in a template) or 'outside',
-- which stands for every Agent in other Teams. Edges are directed allow rules. With answers_only
-- the source writes to the target only in answer: one message for each message it was sent.
CREATE TABLE team_policy_edges (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  target TEXT NOT NULL,
  -- When the edge became one for answers only: what its other end sent before is not there to
  -- answer. NULL while it allows any message.
  answers_only_since INTEGER,
  CHECK (source <> target),
  PRIMARY KEY (team_id, source, target)
);
CREATE TABLE team_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  user_md TEXT,
  policy_mode TEXT NOT NULL DEFAULT 'open' CHECK (policy_mode IN ('open', 'restricted')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- Whether a Team made from it reads About you; saved from a Team, it is that Team's.
  reads_about_you INTEGER NOT NULL DEFAULT 1 CHECK (reads_about_you IN (0, 1))
);
CREATE TABLE team_template_slots (
  template_id TEXT NOT NULL REFERENCES team_templates(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  agent_name TEXT NOT NULL,
  model_override TEXT,
  reasoning_level TEXT CHECK (reasoning_level IS NULL
    OR reasoning_level IN ('default','off','minimal','low','medium','high','xhigh','max')),
  layout_x REAL,
  layout_y REAL,
  PRIMARY KEY (template_id, position)
);
CREATE TABLE team_template_edges (
  template_id TEXT NOT NULL REFERENCES team_templates(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  target TEXT NOT NULL,
  answers_only INTEGER NOT NULL DEFAULT 0 CHECK (answers_only IN (0, 1)),
  CHECK (source <> target),
  PRIMARY KEY (template_id, source, target)
);

-- Follow-up queue: user input that waits for the Agent's current turn, oldest first. Responses
-- stay in Pi's session file. A Telegram item keeps the message it came from (origin_json);
-- telegram_message is that message's chat:message id, so a redelivered update is queued once.
CREATE TABLE user_queue_controls (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0,1))
);
CREATE TABLE user_queue_items (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('http','telegram')),
  telegram_message TEXT UNIQUE,
  origin_json TEXT,
  status TEXT NOT NULL
    CHECK (status IN ('pending','running','completed','failed','cancelled')),
  text TEXT NOT NULL,
  diagnostic TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  FOREIGN KEY (agent_id, conversation_id)
    REFERENCES agent_conversations(agent_id, id) ON DELETE CASCADE
);
CREATE INDEX user_queue_agent_order ON user_queue_items(agent_id, status, created_at);
CREATE TABLE user_queue_attachments (
  item_id TEXT NOT NULL REFERENCES user_queue_items(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  name TEXT,
  mime_type TEXT NOT NULL,
  bytes BLOB NOT NULL,
  PRIMARY KEY (item_id, ordinal)
);

-- Turns that last (BAZ-161, BAZ-162).
-- The turns that run now. A start finds here the ones a stop of the daemon cut short, and goes on
-- with them. `request_json` is what the turn that goes on needs to know of the first: what
-- started it, whether the owner may be asked, the work that ends with it (a follow-up, a
-- schedule's run). `resumed` marks a turn that already goes on with a cut one, and `progressed`
-- that it has made a step since: cut again without one, it is not taken up a second time.
-- `steps_json` names the tool calls that run now, each by a digest of what it is, and `cut_json`
-- those that ran when a stop cut the turn before: a call that runs at two cuts may be what stops
-- the daemon, so the turn is not taken up again either.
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
-- What an Agent asked the owner and still waits for: a command or a tool to allow, a question,
-- something to do, a secret to give. It waits as long as it takes, a restart included, and an
-- answered one is in the conversation. `ask_json` is the card as it is shown.
CREATE TABLE waiting_asks (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('approval','question')),
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  ask_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX waiting_asks_agent ON waiting_asks(agent_id, created_at);

-- Attention acknowledgements, and Telegram notifications of new Attention items
CREATE TABLE attention_acknowledgements (
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  acknowledged_at INTEGER NOT NULL,
  PRIMARY KEY (source_kind, source_id)
);
CREATE TABLE notification_settings (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  kinds_json TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  quiet_json TEXT,
  -- Items last updated before notifications were switched on are never sent.
  enabled_at INTEGER
);
-- One row per open Attention item already sent; removed once the item is no longer open.
CREATE TABLE attention_notified (
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  notified_at INTEGER NOT NULL,
  PRIMARY KEY (source_kind, source_id)
);

-- Agent results: files an Agent delivered or made (deliver_file, image_generate, video, sound,
-- speech, canvas), kept as files of the home, `results/<id>` (no Agent foreign key: a result
-- outlives its Agent). One tool call can save several images, numbered by source_index.
CREATE TABLE agent_results (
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
-- The bytes of results saved before 0.86.0, which kept them in the database: the daemon writes
-- each into its file when it starts, then drops it here.
CREATE TABLE agent_result_bytes (
  result_id TEXT PRIMARY KEY REFERENCES agent_results(id) ON DELETE CASCADE,
  bytes BLOB NOT NULL
);
CREATE INDEX agent_results_team_time ON agent_results(team_id, created_at DESC, id DESC);

-- Coding environments
CREATE TABLE team_coding_environments (
  team_id TEXT PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE,
  image TEXT,
  cwd TEXT NOT NULL DEFAULT '.'
);


-- Commands an Agent may run without asking: a dangerous command that starts with one of its
-- prefixes (whole words) is allowed, when it is a single simple command (lib/bash-approval.ts).
CREATE TABLE command_rules (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  prefix TEXT NOT NULL CHECK (length(trim(prefix)) > 0),
  created_at INTEGER NOT NULL,
  UNIQUE (agent_id, prefix)
);
