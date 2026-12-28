-- 0.99.4: an Agent template and an Agent can choose the model and the fallback of each media
-- ability (images, video, music and sound, speech, transcription), as they do for Chat. Each is a
-- `provider:model`, `off` for none, or NULL to follow: an Agent its template, a template Setup.
-- No row is a choice yet, so every Agent goes on with what Setup has.
CREATE TABLE profile_ability_models (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  ability TEXT NOT NULL
    CHECK (ability IN ('images','video','audio','speech','transcription')),
  model TEXT,
  fallback_model TEXT,
  PRIMARY KEY (profile_id, ability)
);
CREATE TABLE agent_ability_models (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  ability TEXT NOT NULL
    CHECK (ability IN ('images','video','audio','speech','transcription')),
  model TEXT,
  fallback_model TEXT,
  PRIMARY KEY (agent_id, ability)
);
