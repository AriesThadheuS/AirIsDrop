/**
 * ============================================================
 * Session Expiry Manager — 60-Second Multi-Share Window
 * ============================================================
 *
 * Handles:
 *   1. 60-second session window enforcement (initiated_at → +60s)
 *   2. Multi-receiver support within window (multi_share_enabled)
 *   3. Auto-purge of expired sessions
 *   4. Audit logging to transfer_audit_history
 *
 * PART 2A: Expiry Management & Audit Logging
 *
 * ============================================================
 */

'use strict';

const pool = require('../config/mysql');
const { v4: uuidv4 } = require('uuid');
const stagingAdapter = require('../storage/stagingAdapter');

// ── CONSTANTS ────────────────────────────────────────────────────────────────
const SESSION_WINDOW_SECONDS = 60;
const CLEANUP_INTERVAL_MS = 10000; // Check every 10 seconds
const AUDIT_BATCH_SIZE = 100; // Purge in batches
const GRACE_PERIOD_SECONDS = 10; // P0 FIX: 10-second grace period before deleting rows for in-flight downloads

// ── HELPER: Convert MySQL SQL to PostgreSQL ──────────────────────────────────
/**
 * Convert MySQL-specific syntax to PostgreSQL
 * - Replace ? with $1, $2, ...
 * - DATE_ADD/DATE_SUB(NOW(), INTERVAL X ...) → arithmetic with INTERVAL
 * - INTERVAL syntax → PostgreSQL format
 */
function convertMySqlToPostgres(sql, params) {
  if (!sql || typeof sql !== 'string') {
    throw new Error(`[SessionExpiry] Invalid SQL: ${sql}`);
  }

  let converted = sql;
  
  // Replace ? placeholders with $1, $2, etc.
  let paramIndex = 1;
  converted = converted.replace(/\?/g, () => `$${paramIndex++}`);
  
  // DATE_ADD(NOW(), INTERVAL X SECOND) → (CURRENT_TIMESTAMP + INTERVAL '1 second' * X)
  converted = converted.replace(
    /DATE_ADD\s*\(\s*NOW\s*\(\s*\)\s*,\s*INTERVAL\s+(\$\d+|\d+)\s+SECOND\s*\)/gi,
    (match, interval) => `(CURRENT_TIMESTAMP + INTERVAL '1 second' * ${interval})`
  );
  
  // DATE_SUB(NOW(), INTERVAL X SECOND) → (CURRENT_TIMESTAMP - INTERVAL '1 second' * X)
  converted = converted.replace(
    /DATE_SUB\s*\(\s*NOW\s*\(\s*\)\s*,\s*INTERVAL\s+(\$\d+|\d+)\s+SECOND\s*\)/gi,
    (match, interval) => `(CURRENT_TIMESTAMP - INTERVAL '1 second' * ${interval})`
  );
  
  // DATE_ADD(NOW(), INTERVAL X MINUTE) → (CURRENT_TIMESTAMP + INTERVAL '1 minute' * X)
  converted = converted.replace(
    /DATE_ADD\s*\(\s*NOW\s*\(\s*\)\s*,\s*INTERVAL\s+(\$\d+|\d+)\s+MINUTE\s*\)/gi,
    (match, interval) => `(CURRENT_TIMESTAMP + INTERVAL '1 minute' * ${interval})`
  );
  
  // DATE_SUB(NOW(), INTERVAL X MINUTE) → (CURRENT_TIMESTAMP - INTERVAL '1 minute' * X)
  converted = converted.replace(
    /DATE_SUB\s*\(\s*NOW\s*\(\s*\)\s*,\s*INTERVAL\s+(\$\d+|\d+)\s+MINUTE\s*\)/gi,
    (match, interval) => `(CURRENT_TIMESTAMP - INTERVAL '1 minute' * ${interval})`
  );
  
  // DATE_ADD(NOW(), INTERVAL X DAY) → (CURRENT_TIMESTAMP + INTERVAL '1 day' * X)
  converted = converted.replace(
    /DATE_ADD\s*\(\s*NOW\s*\(\s*\)\s*,\s*INTERVAL\s+(\$\d+|\d+)\s+DAY\s*\)/gi,
    (match, days) => `(CURRENT_TIMESTAMP + INTERVAL '1 day' * ${days})`
  );
  
  // DATE_SUB(NOW(), INTERVAL X DAY) → (CURRENT_TIMESTAMP - INTERVAL '1 day' * X)
  converted = converted.replace(
    /DATE_SUB\s*\(\s*NOW\s*\(\s*\)\s*,\s*INTERVAL\s+(\$\d+|\d+)\s+DAY\s*\)/gi,
    (match, days) => `(CURRENT_TIMESTAMP - INTERVAL '1 day' * ${days})`
  );
  
  // INTERVAL N DAY → INTERVAL 'N days' or (INTERVAL '1 day' * N)
  converted = converted.replace(
    /INTERVAL\s+(\$\d+|\d+)\s+DAY/gi,
    (match, days) => {
      if (days.startsWith('$')) {
        return `(INTERVAL '1 day' * ${days})`;
      }
      return `INTERVAL '${days} days'`;
    }
  );
  
  // INTERVAL N MINUTE → INTERVAL 'N minutes'
  converted = converted.replace(
    /INTERVAL\s+(\$\d+|\d+)\s+MINUTE/gi,
    (match, mins) => {
      if (mins.startsWith('$')) {
        return `(INTERVAL '1 minute' * ${mins})`;
      }
      return `INTERVAL '${mins} minutes'`;
    }
  );

  // TIMESTAMPDIFF(SECOND, col, NOW()) → EXTRACT(EPOCH FROM (NOW() - col))
  converted = converted.replace(
    /TIMESTAMPDIFF\s*\(\s*SECOND\s*,\s*([^,]+?)\s*,\s*NOW\s*\(\s*\)\s*\)/gi,
    (_, col) => `EXTRACT(EPOCH FROM (NOW() - ${col.trim()}))`
  );

  // GREATEST(a, b) — compatible in PostgreSQL, no change needed

  // DELETE FROM table WHERE ... LIMIT N → DELETE FROM table WHERE ctid IN (SELECT ctid ... LIMIT N)
  converted = converted.replace(
    /DELETE\s+FROM\s+(\w+)\s+WHERE\s+(.+?)\s+LIMIT\s+(\$\d+|\d+)(?=\s*;?\s*$)/gis,
    (_, tableName, whereClause, limit) =>
      `DELETE FROM ${tableName} WHERE ctid IN (SELECT ctid FROM ${tableName} WHERE ${whereClause} LIMIT ${limit})`
  );

  return converted;
}

// ── HELPER: Guard connection.execute for PostgreSQL ──────────────────────────
/**
 * Run query on connection, handling both MySQL and PostgreSQL interfaces
 * MySQL: connection.execute(sql, params)
 * PostgreSQL: connection.query(sql, params) with $1, $2, ... placeholders
 */
async function runQuery(connection, sql, params = []) {
  try {
    if (!sql || typeof sql !== 'string') {
      throw new Error(`[SessionExpiry] Invalid SQL passed to runQuery: ${sql}`);
    }

    if (typeof connection.execute === 'function') {
      // MySQL interface (mysql2/promise) — returns [rows, fields] tuple
      return await connection.execute(sql, params);
    } else if (typeof connection.query === 'function') {
      // PostgreSQL interface (pg PoolClient) — returns { rows, rowCount }
      // Must convert MySQL syntax AND return MySQL2-compatible [rows_or_header, fields] tuple
      const convertedSql = convertMySqlToPostgres(sql, params);
      const result = await connection.query(convertedSql, params);
      const isWrite = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql);
      if (isWrite) {
        // Return ResultSetHeader-compatible object as first element
        return [{ affectedRows: result.rowCount ?? 0, rowCount: result.rowCount ?? 0, rows: result.rows }, result.fields || []];
      }
      // SELECT: return rows array as first element (MySQL2 convention)
      return [result.rows, result.fields || []];
    } else {
      throw new Error('[SessionExpiry] Connection object has neither execute() nor query() method');
    }
  } catch (err) {
    console.error('[SessionExpiry] runQuery error:', {
      message: err.message,
      code: err.code,
      sqlPrefix: sql ? sql.slice(0, 120) : 'NO_SQL',
      paramCount: params ? params.length : 0,
    });
    throw err;
  }
}

// ── SINGLETON: Cleanup interval timer ────────────────────────────────────────
let cleanupTimerId = null;

/**
 * Start the 60-second session cleanup job (runs every 10 seconds)
 */
function startSessionCleanup() {
  if (cleanupTimerId) {
    console.log('[SessionExpiry] Cleanup job already running');
    return;
  }

  cleanupTimerId = setInterval(async () => {
    try {
      await purgeExpiredSessions();
    } catch (err) {
      console.error('[SessionExpiry] Cleanup job error:', err.message);
    }
  }, CLEANUP_INTERVAL_MS);

  console.log('[SessionExpiry] ✅ Cleanup job started (runs every 10s)');
}

/**
 * Stop the session cleanup job
 */
function stopSessionCleanup() {
  if (cleanupTimerId) {
    clearInterval(cleanupTimerId);
    cleanupTimerId = null;
    console.log('[SessionExpiry] Cleanup job stopped');
  }
}

/**
 * Check if session is within 60-second window
 * 
 * Returns: { isValid: boolean, secondsRemaining: number, message: string }
 */
async function isSessionWithinWindow(sessionId) {
  try {
    const [rows] = await pool.execute(
      // BUG-HIGH-3 FIX: include sender_uid so logTransferExpiry() gets a real value
      // instead of always passing null (session.sender_id was undefined because the
      // SELECT only fetched session_id, initiated_at, status).
      `SELECT session_id, sender_uid, initiated_at, status
       FROM p2p_sessions
       WHERE session_id = ?`,
      [sessionId]
    );

    if (rows.length === 0) {
      return {
        isValid: false,
        secondsRemaining: 0,
        message: 'Session not found',
        statusCode: 404,
      };
    }

    const session = rows[0];
    const initiatedAt = new Date(session.initiated_at);
    const now = new Date();
    const elapsedSeconds = Math.floor((now - initiatedAt) / 1000);
    const secondsRemaining = Math.max(0, SESSION_WINDOW_SECONDS - elapsedSeconds);

    // ── Check window validity ────────────────────────────────────────────────
    if (elapsedSeconds > SESSION_WINDOW_SECONDS) {
      // Window expired — mark session as EXPIRED
      console.log(`[SessionExpiry] Window expired for session ${sessionId} (${elapsedSeconds}s elapsed)`);
      
      // BUG-HIGH-3 FIX: use sender_uid (fetched above) — not session.sender_id which was undefined
      await logTransferExpiry(sessionId, session.sender_uid || null, 'EXPIRED', 'Session window exceeded 60 seconds');
      
      // Update session status
      try {
        await pool.execute(
          `UPDATE p2p_sessions SET status = 'EXPIRED' WHERE session_id = ?`,
          [sessionId]
        );
      } catch (updateErr) {
        console.error(`[SessionExpiry] Could not mark session expired:`, updateErr.message);
      }

      return {
        isValid: false,
        secondsRemaining: 0,
        message: `Session window expired (${elapsedSeconds}s > 60s limit)`,
        statusCode: 410, // 410 Gone
      };
    }

    // ── Window still active ──────────────────────────────────────────────────
    return {
      isValid: true,
      secondsRemaining,
      message: `✓ Session active (${secondsRemaining}s remaining)`,
      statusCode: 200,
    };

  } catch (err) {
    console.error(`[SessionExpiry] Error checking session window:`, err.message);
    return {
      isValid: false,
      secondsRemaining: 0,
      message: 'Internal error checking session',
      statusCode: 500,
    };
  }
}

/**
 * Register receiver accepting transfer within 60-second window
 * 
 * Tracks when receiver accepts (for multi-receiver scenarios)
 */
async function registerReceiverAcceptance(sessionId, receiverId) {
  try {
    // BUG-HIGH-4 FIX: p2p_sessions schema uses `receiver_uid` not `receiver_id`.
    // The old UPDATE silently affected 0 rows on every call because the column
    // `receiver_id` does not exist — no error was thrown but the receiver was
    // never recorded, breaking session pairing for multi-share scenarios.
    const [result] = await pool.execute(
      `UPDATE p2p_sessions 
       SET receiver_uid = ?, receiver_accepted_at = NOW(), status = 'ACTIVE'
       WHERE session_id = ? AND initiated_at > DATE_SUB(NOW(), INTERVAL ? SECOND)`,
      [receiverId, sessionId, SESSION_WINDOW_SECONDS]
    );

    if (result.affectedRows === 0) {
      console.warn(`[SessionExpiry] Could not register receiver (session may be expired): ${sessionId}`);
      return {
        success: false,
        message: 'Session window expired or not found',
      };
    }

    console.log(`[SessionExpiry] ✓ Receiver ${receiverId} registered for session ${sessionId}`);

    return {
      success: true,
      message: 'Receiver registered successfully',
    };

  } catch (err) {
    console.error(`[SessionExpiry] Error registering receiver:`, err.message);
    return {
      success: false,
      message: 'Internal error registering receiver',
    };
  }
}

/**
 * Log transfer completion to audit trail
 */
async function logTransferCompletion(sessionId, senderId, receiverId, fileName, fileSizeBytes) {
  try {
    const auditId = uuidv4();
    await pool.execute(
      `INSERT INTO transfer_audit_history 
       (session_id, sender_id, receiver_id, last_transfer_at, last_file_name, 
        file_size_bytes, transfer_status, transferred_at, window_start_at)
       VALUES (?, ?, ?, NOW(), ?, ?, 'COMPLETED', NOW(), 
               (SELECT initiated_at FROM p2p_sessions WHERE session_id = ?))`,
      [sessionId, senderId, receiverId, fileName, fileSizeBytes, sessionId]
    );

    console.log(`[SessionExpiry] ✓ Audit logged: Transfer COMPLETED (session ${sessionId})`);
  } catch (err) {
    console.error(`[SessionExpiry] Error logging transfer completion:`, err.message);
  }
}

/**
 * Log transfer expiry to audit trail
 */
async function logTransferExpiry(sessionId, senderId, status = 'EXPIRED', reason = null) {
  try {
    await pool.execute(
      `INSERT INTO transfer_audit_history 
       (session_id, sender_id, receiver_id, last_transfer_at, transfer_status, 
        reason_if_failed, transferred_at, window_start_at, window_duration_seconds)
       VALUES (?, ?, NULL, NOW(), ?, ?, NOW(), 
               (SELECT initiated_at FROM p2p_sessions WHERE session_id = ?), ?)`,
      [sessionId, senderId, status, reason, sessionId, SESSION_WINDOW_SECONDS]
    );

    console.log(`[SessionExpiry] ✓ Audit logged: Transfer ${status} (session ${sessionId})`);
  } catch (err) {
    console.error(`[SessionExpiry] Error logging transfer expiry:`, err.message);
  }
}

/**
 * Log transfer failure to audit trail
 */
async function logTransferFailure(sessionId, senderId, receiverId, reason) {
  try {
    await pool.execute(
      `INSERT INTO transfer_audit_history 
       (session_id, sender_id, receiver_id, last_transfer_at, transfer_status, 
        reason_if_failed, transferred_at, window_start_at)
       VALUES (?, ?, ?, NOW(), 'FAILED', ?, NOW(), 
               (SELECT initiated_at FROM p2p_sessions WHERE session_id = ?))`,
      [sessionId, senderId, receiverId, reason, sessionId]
    );

    console.log(`[SessionExpiry] ✓ Audit logged: Transfer FAILED (session ${sessionId})`);
  } catch (err) {
    console.error(`[SessionExpiry] Error logging transfer failure:`, err.message);
  }
}

/**
 * Purge expired sessions and auto-delete old audit records
 * 
 * Runs every 10 seconds:
 *   1. Find sessions beyond 60-second window
 *   2. Mark as EXPIRED (if not already)
 *   3. Audit log the expiry
 *   4. Delete old audit records (>30 days)
 */
async function purgeExpiredSessions() {
  let connection;
  try {
    connection = await pool.getConnection();

    // ── PHASE 1: Mark expired sessions ───────────────────────────────────────
    try {
      const [expiredSessions] = await runQuery(connection,
        // BUG-HIGH-3 FIX: include sender_uid so logTransferExpiry() gets a real value
        `SELECT session_id, sender_uid, status
         FROM p2p_sessions 
         WHERE status IN ('INITIATED', 'PAIRING', 'ACTIVE')
         AND initiated_at < DATE_SUB(NOW(), INTERVAL ? SECOND)
         LIMIT ?`,
        [SESSION_WINDOW_SECONDS, AUDIT_BATCH_SIZE]
      );

      if (expiredSessions.length > 0) {
        console.log(`[SessionExpiry] Found ${expiredSessions.length} expired sessions to process`);

        for (const session of expiredSessions) {
          try {
            // Mark as expired in both p2p_sessions and encrypted_sessions
            await runQuery(connection,
              `UPDATE p2p_sessions SET status = 'EXPIRED' WHERE session_id = ?`,
              [session.session_id]
            );
            await runQuery(connection,
              `UPDATE encrypted_sessions SET status = 'EXPIRED' WHERE session_id = ?`,
              [session.session_id]
            );

            // BUG-HIGH-3 FIX: use session.sender_uid (now fetched in SELECT above)
            await logTransferExpiry(session.session_id, session.sender_uid || null, 'EXPIRED', 'Auto-purge: 60s window exceeded');

            console.log(`[SessionExpiry] ✓ Marked expired: ${session.session_id}`);
          } catch (expireErr) {
            console.error(`[SessionExpiry] Error processing expired session ${session.session_id}:`, {
              message: expireErr.message,
              code: expireErr.code,
            });
          }
        }

        // P1-A3: Reconcile staged object deletion for sessions already marked EXPIRED
        const expiredIds = expiredSessions.map((s) => s.session_id).filter(Boolean);
        await stagingAdapter.reconcileExpiredSessions(expiredIds).catch((recErr) => {
          console.warn('[SessionExpiry] Staging reconciliation warning:', recErr.message);
        });
      }
    } catch (phase1Err) {
      console.error('[SessionExpiry] PHASE 1 error (marking expired sessions):', {
        message: phase1Err.message,
        code: phase1Err.code,
      });
    }

    // ── PHASE 2: Delete old audit records (>30 days) ─────────────────────────
    try {
      const [deleteResult] = await runQuery(connection,
        `DELETE FROM transfer_audit_history 
         WHERE transferred_at < DATE_SUB(NOW(), INTERVAL 30 DAY)
         AND transfer_status IN ('EXPIRED', 'FAILED', 'CANCELLED')
         LIMIT ?`,
        [AUDIT_BATCH_SIZE]
      );

      if (deleteResult.affectedRows > 0) {
        console.log(`[SessionExpiry] ✓ Purged ${deleteResult.affectedRows} old audit records (>30 days)`);
      }
    } catch (phase2Err) {
      console.error('[SessionExpiry] PHASE 2 error (deleting old audit records):', {
        message: phase2Err.message,
        code: phase2Err.code,
      });
    }

  } catch (err) {
    console.error(`[SessionExpiry] Purge error (outer):`, {
      message: err.message,
      code: err.code,
    });
  } finally {
    if (connection) {
      try {
        await connection.release();
      } catch (releaseErr) {
        console.error('[SessionExpiry] Error releasing connection:', releaseErr.message);
      }
    }
  }
}

/**
 * Query session window status for diagnostics
 */
async function getSessionWindowStatus(sessionId) {
  try {
    const [rows] = await pool.execute(
      `SELECT
         session_id,
         status,
         initiated_at,
         multi_share_enabled,
         TIMESTAMPDIFF(SECOND, initiated_at, NOW()) as elapsed_seconds,
         GREATEST(0, 60 - TIMESTAMPDIFF(SECOND, initiated_at, NOW())) as seconds_remaining,
         CASE
           WHEN TIMESTAMPDIFF(SECOND, initiated_at, NOW()) > 60 THEN 'EXPIRED'
           WHEN status IN ('COMPLETED', 'TRANSFERRED') THEN 'COMPLETED'
           ELSE 'ACTIVE'
         END as effective_status
       FROM p2p_sessions
       WHERE session_id = ?`,
      [sessionId]
    );

    if (rows.length === 0) {
      return null;
    }

    return rows[0];

  } catch (err) {
    console.error('[SessionExpiry] Error getting session status:', err.message);
    return null;
  }
}

/**
 * Get audit history for a session
 */
async function getAuditHistory(sessionId) {
  try {
    const [rows] = await pool.execute(
      `SELECT 
         id,
         session_id,
         sender_id,
         receiver_id,
         last_file_name,
         file_size_bytes,
         transfer_status,
         reason_if_failed,
         transferred_at,
         window_start_at,
         window_duration_seconds
       FROM transfer_audit_history 
       WHERE session_id = ?
       ORDER BY transferred_at DESC
       LIMIT 10`,
      [sessionId]
    );

    return rows;

  } catch (err) {
    console.error('[SessionExpiry] Error getting audit history:', err.message);
    return [];
  }
}

// ── EXPORTS ──────────────────────────────────────────────────────────────────
module.exports = {
  SESSION_WINDOW_SECONDS,
  startSessionCleanup,
  stopSessionCleanup,
  isSessionWithinWindow,
  registerReceiverAcceptance,
  logTransferCompletion,
  logTransferExpiry,
  logTransferFailure,
  purgeExpiredSessions,
  getSessionWindowStatus,
  getAuditHistory,
};
