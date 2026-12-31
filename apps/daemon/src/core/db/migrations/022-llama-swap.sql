-- 0.103.0: the provider that was `multi-gufo` is `llama-swap`, the server Bazilion talks to
-- (BAZ-158). What the home holds under the old name moves to the new one: the provider's address
-- and key, whether it is in use, its chat models, and every place that names one of its models
-- (`multi-gufo:<model>`). A secret's name is not part of its encryption, so its envelope moves
-- as it is. Nothing under the new name can be there yet: no release before this one took it.
UPDATE OR REPLACE config SET key = 'LLAMA_SWAP_URL' WHERE key = 'MULTI_GUFO_URL';
UPDATE OR REPLACE config SET key = 'LLAMA_SWAP_API_KEY' WHERE key = 'MULTI_GUFO_API_KEY';
UPDATE OR REPLACE secrets SET key = 'LLAMA_SWAP_URL' WHERE key = 'MULTI_GUFO_URL';
UPDATE OR REPLACE secrets SET key = 'LLAMA_SWAP_API_KEY' WHERE key = 'MULTI_GUFO_API_KEY';
UPDATE OR REPLACE provider_state SET provider_id = 'llama-swap' WHERE provider_id = 'multi-gufo';
UPDATE OR REPLACE provider_models SET provider = 'llama-swap' WHERE provider = 'multi-gufo';
-- The model and the fallback of Agent templates, Agents and the places of Team templates.
UPDATE profiles SET default_model = 'llama-swap:' || substr(default_model, 12)
WHERE default_model LIKE 'multi-gufo:%';
UPDATE profiles SET fallback_model = 'llama-swap:' || substr(fallback_model, 12)
WHERE fallback_model LIKE 'multi-gufo:%';
UPDATE agents SET model_override = 'llama-swap:' || substr(model_override, 12)
WHERE model_override LIKE 'multi-gufo:%';
UPDATE agents SET fallback_model = 'llama-swap:' || substr(fallback_model, 12)
WHERE fallback_model LIKE 'multi-gufo:%';
UPDATE team_template_slots SET model_override = 'llama-swap:' || substr(model_override, 12)
WHERE model_override LIKE 'multi-gufo:%';
-- The models templates and Agents chose for an ability.
UPDATE profile_ability_models SET model = 'llama-swap:' || substr(model, 12)
WHERE model LIKE 'multi-gufo:%';
UPDATE profile_ability_models SET fallback_model = 'llama-swap:' || substr(fallback_model, 12)
WHERE fallback_model LIKE 'multi-gufo:%';
UPDATE agent_ability_models SET model = 'llama-swap:' || substr(model, 12)
WHERE model LIKE 'multi-gufo:%';
UPDATE agent_ability_models SET fallback_model = 'llama-swap:' || substr(fallback_model, 12)
WHERE fallback_model LIKE 'multi-gufo:%';
-- The settings that name a model: Setup's for each ability and its fallback, for chat's
-- fallback, for the review and for memory search. No other setting's value starts like one.
UPDATE config SET value = 'llama-swap:' || substr(value, 12) WHERE value LIKE 'multi-gufo:%';
-- Kept as JSON: the context windows set by hand, by `provider:model`, and each provider's last
-- test, by provider.
UPDATE config SET value = replace(value, '"multi-gufo:', '"llama-swap:')
WHERE key = 'MODEL_CONTEXT_WINDOWS';
UPDATE config SET value = replace(value, '"multi-gufo":', '"llama-swap":')
WHERE key = 'PROVIDER_CHECKS';
-- The model a saved picture was made with.
UPDATE agent_results SET image_model = 'llama-swap:' || substr(image_model, 12)
WHERE image_model LIKE 'multi-gufo:%';
