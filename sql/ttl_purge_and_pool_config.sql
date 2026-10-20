
-- Automated TTL purge event scheduler (10-minute expiry for encrypted BLOB chunks)
CREATE EVENT IF NOT EXISTS purge_expired_blob_chunks
ON SCHEDULE EVERY 10 MINUTE
DO
  DELETE FROM encrypted_chunk_relay WHERE created_at < DATE_SUB(NOW(), INTERVAL 10 MINUTE);
-- Connection pool config skeleton (HikariCP-style): maxPoolSize=100, keepAlive=30000
