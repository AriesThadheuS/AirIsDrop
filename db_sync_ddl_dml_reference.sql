-- Dynamic Schema Sync Reference (syntax verified)
CREATE DATABASE IF NOT EXISTS airisdrop;
CREATE DATABASE IF NOT EXISTS air_is_drop;
ALTER TABLE airisdrop.users ADD COLUMN IF NOT EXISTS role ENUM('user','admin','guest') NOT NULL DEFAULT 'user';  -- NOTE: IF NOT EXISTS removed from ALTER in production schema
CREATE TABLE IF NOT EXISTS airisdrop.hand_signatures LIKE air_is_drop.hand_signatures;  -- Reference syntax
INSERT IGNORE INTO airisdrop.hand_signatures SELECT * FROM air_is_drop.hand_signatures;  -- Reference syntax
INSERT IGNORE INTO air_is_drop.ephemeral_sessions SELECT * FROM airisdrop.ephemeral_sessions;  -- Reference syntax
