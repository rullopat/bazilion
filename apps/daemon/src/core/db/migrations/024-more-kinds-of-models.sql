-- 0.107.0: five more abilities have a model of their own, chosen by an Agent template and an
-- Agent as the others are: a voice described in words, a voice cloned from a recording, a picture
-- as SVG, decisions and moderation. The two tables of those choices name the abilities they take,
-- so each is made again with the longer list; every choice there is stays as it is.
CREATE TABLE profile_ability_models_new (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  ability TEXT NOT NULL
    CHECK (ability IN ('images','video','audio','speech','transcription',
      'voice-design','voice-cloning','svg','decisions','moderation')),
  model TEXT,
  fallback_model TEXT,
  PRIMARY KEY (profile_id, ability)
);
INSERT INTO profile_ability_models_new (profile_id, ability, model, fallback_model)
SELECT profile_id, ability, model, fallback_model FROM profile_ability_models;
DROP TABLE profile_ability_models;
ALTER TABLE profile_ability_models_new RENAME TO profile_ability_models;
CREATE TABLE agent_ability_models_new (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  ability TEXT NOT NULL
    CHECK (ability IN ('images','video','audio','speech','transcription',
      'voice-design','voice-cloning','svg','decisions','moderation')),
  model TEXT,
  fallback_model TEXT,
  PRIMARY KEY (agent_id, ability)
);
INSERT INTO agent_ability_models_new (agent_id, ability, model, fallback_model)
SELECT agent_id, ability, model, fallback_model FROM agent_ability_models;
DROP TABLE agent_ability_models;
ALTER TABLE agent_ability_models_new RENAME TO agent_ability_models;
