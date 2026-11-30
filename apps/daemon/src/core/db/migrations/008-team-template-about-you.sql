-- 0.70.1: a Team template remembers whether the Team it makes reads About you (BAZ-108). The
-- templates there are make Teams that read it, as they did.
ALTER TABLE team_templates ADD COLUMN reads_about_you INTEGER NOT NULL DEFAULT 1
  CHECK (reads_about_you IN (0, 1));
