-- B-07 FIX: Add composite index on (sender_id, status) for sender + status queries
-- This resolves O(n) table scans to O(log n) index lookups on high-volume senders
-- Used in: transferRoutes.js findIncomingTransfersForReceiver() which queries sender_id + status='GRABBED'

CREATE INDEX IF NOT EXISTS idx_encrypted_sessions_sender_status 
  ON encrypted_sessions(sender_id, status)
  WHERE status IN ('PENDING', 'GRABBED', 'TRANSFERRED', 'EXPIRED');

-- Optional: Verify index exists (PostgreSQL only, not MySQL)
-- SELECT indexname FROM pg_indexes WHERE indexname = 'idx_encrypted_sessions_sender_status';
