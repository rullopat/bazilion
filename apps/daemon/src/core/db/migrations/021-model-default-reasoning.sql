-- An Agent, an Agent template and a Team template's place can be left at the model's default
-- reasoning (`default`): its server is sent no level. Until now multi-gufo's models were never sent
-- one, so what runs on them moves to `default` and goes on reasoning as it did. `max` is a level of
-- its own above `xhigh`.
CREATE TABLE team_template_slots_new (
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
-- A place without a level of its own takes its Agent template's. Where the two run on different
-- models, one of them multi-gufo's, the place now says its own, since the template's changes below
-- or is not the one it ran at.
INSERT INTO team_template_slots_new
  (template_id, position, profile_id, agent_name, model_override, reasoning_level, layout_x, layout_y)
SELECT slot.template_id, slot.position, slot.profile_id, slot.agent_name, slot.model_override,
  CASE
    WHEN COALESCE(slot.model_override, profile.default_model) LIKE 'multi-gufo:%' THEN
      CASE
        WHEN slot.reasoning_level IS NULL AND profile.default_model LIKE 'multi-gufo:%' THEN NULL
        ELSE 'default'
      END
    WHEN profile.default_model LIKE 'multi-gufo:%' THEN
      COALESCE(slot.reasoning_level, profile.reasoning_level)
    ELSE slot.reasoning_level
  END,
  slot.layout_x, slot.layout_y
FROM team_template_slots slot JOIN profiles profile ON profile.id = slot.profile_id;
DROP TABLE team_template_slots;
ALTER TABLE team_template_slots_new RENAME TO team_template_slots;
UPDATE agents SET reasoning_level = 'default'
WHERE COALESCE(model_override,
  (SELECT default_model FROM profiles WHERE profiles.id = agents.profile_id)) LIKE 'multi-gufo:%';
UPDATE profiles SET reasoning_level = 'default' WHERE default_model LIKE 'multi-gufo:%';
