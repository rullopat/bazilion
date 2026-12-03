-- 0.76.0: a message keeps the conversation it was sent from, so that the reply to it is handled
-- in that conversation and not in whichever one the asker has open when the reply comes.
ALTER TABLE messages ADD COLUMN conversation_id TEXT;
