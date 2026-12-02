-- 0.72.0: the end of a scheduled run is told to the owner's devices, unless they turn that off
-- for the schedule. Every schedule there is tells them from now on.
ALTER TABLE agent_triggers ADD COLUMN notify INTEGER NOT NULL DEFAULT 1 CHECK (notify IN (0, 1));
