-- 0.85.0: an Agent can choose its own fallback model (BAZ-128), the model that takes a turn over
-- when a provider refuses its reply: a `provider:model`, `off` for none, or NULL for Setup's
-- (BAZILION_FALLBACK_MODEL). Every Agent there is takes Setup's, which is none until it is set.
ALTER TABLE agents ADD COLUMN fallback_model TEXT;
