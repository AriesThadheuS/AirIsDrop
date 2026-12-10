/**
 * patch_transfer_routes.cjs — one-shot surgical patcher for transferRoutes.js
 * Applies: file_md5 chain, withTransaction on ungrab, Idempotency-Key on
 * /initiate, receiver_id→receiver_uid fix on handshake route.
 */
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'server', 'routes', 'transferRoutes.js');
let src = fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');  // normalize to LF (repo form)
let applied = 0;

function must(name, oldStr, newStr) {
  if (!src.includes(oldStr)) {
    console.error(`PATCH FAILED (anchor not found): ${name}`);
    process.exit(1);
  }
  if (src.includes(newStr)) {
    console.log(`SKIP (already applied): ${name}`);
    return;
  }
  src = src.replace(oldStr, newStr);
  applied++;
  console.log(`APPLIED: ${name}`);
}

// ── 1. Import db (for withTransaction) alongside pool ───────────────────────
must(
  'import db config',
  "const pool = require('../config/mysql');",
  "const pool = require('../config/mysql');\nconst db   = require('../config/db');   // PART1-2: withTransaction for atomic multi-table writes"
);

// ── 2. Runtime column ensure: file_md5 on encrypted_sessions ───────────────
must(
  'runtime file_md5 column ensure',
  "// POST /api/v1/transfer/upload-staged\n// Stage file to cloud storage with instant metadata entry",
  `// PART1-1: Runtime schema ensure — add file_md5 to encrypted_sessions if the
// live Aiven schema predates the column (idempotent, INFORMATION_SCHEMA-guarded).
// The /complete integrity check previously SELECTed a column that did not exist
// on fresh deployments, making checksum verification a silent no-op.
(async function ensureFileMd5Column() {
  try {
    const [cols] = await pool.execute(
      \`SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'encrypted_sessions'
         AND COLUMN_NAME = 'file_md5'\`
    );
    if (cols.length === 0) {
      await pool.execute(
        \`ALTER TABLE encrypted_sessions ADD COLUMN file_md5 VARCHAR(32) NULL\`
      );
      console.log('[TransferAPI] Schema ensure: added encrypted_sessions.file_md5');
    }
  } catch (err) {
    console.warn('[TransferAPI] Schema ensure (file_md5) skipped:', err.message);
  }
})();

// POST /api/v1/transfer/upload-staged
// Stage file to cloud storage with instant metadata entry`
);

// ── 3. upload-staged: INSERT file_md5 + fix stale stagingMetadata ref ───────
must(
  'upload INSERT includes file_md5',
  `      await pool.execute(
        \`INSERT INTO encrypted_sessions 
         (session_id, sender_id, file_name, file_path, file_size_bytes, 
          mime_type, status, subject, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)\`,
        [
          stagingSessionId,
          userId,
          fileName,
          \`/staged/\${stagingSessionId}/\${fileName}\`,
          fileBuffer.length,
          mimeType,
          'STAGED_FOR_TRANSFER',
          description || 'Spatial transfer',
          expiresAt,
        ]
      );`,
  `      await pool.execute(
        \`INSERT INTO encrypted_sessions 
         (session_id, sender_id, file_name, file_path, file_size_bytes, 
          mime_type, status, subject, file_md5, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)\`,
        [
          stagingSessionId,
          userId,
          fileName,
          \`/staged/\${stagingSessionId}/\${fileName}\`,
          fileBuffer.length,
          mimeType,
          'STAGED_FOR_TRANSFER',
          description || 'Spatial transfer',
          computedMd5,   // PART1-1: persist checksum so /complete can verify
          expiresAt,
        ]
      );`
);

must(
  'fix stale stagingMetadata.expiresAt reference',
  `    return ok(res, {
      stagingSessionId,
      fileName,
      fileSizeBytes: fileBuffer.length,
      mimeType,
      md5Checksum: computedMd5,
      createdAt: new Date().toISOString(),
      expiresAt: stagingMetadata.expiresAt,
      status: 'STAGED',
      message: 'File staged successfully',
    }, 200);`,
  `    return ok(res, {
      stagingSessionId,
      fileName,
      fileSizeBytes: fileBuffer.length,
      mimeType,
      md5Checksum: computedMd5,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      status: 'STAGED',
      message: 'File staged successfully',
    }, 200);`
);

// ── 4. ungrab: wrap the two UPDATEs in db.withTransaction ───────────────────
must(
  'ungrab atomic multi-table transaction',
  `      // Update session to TRANSFERRED status with receiver verified
      const transferredAt = new Date();
      const [updateResult] = await pool.execute(
        \`UPDATE encrypted_sessions 
         SET status = 'TRANSFERRED', receiver_id = ?, receiver_verified = TRUE, transferred_at = ?, updated_at = NOW()
         WHERE session_id = ?\`,
        [receiverUserId, transferredAt, stagingSessionId]
      );

      // Also bind receiver_uid in p2p_sessions if a P2P signaling session already exists
      await pool.execute(
        \`UPDATE p2p_sessions SET receiver_uid = ? WHERE session_id = ? AND receiver_uid IS NULL\`,
        [String(receiverUserId), stagingSessionId]
      ).catch(() => {});`,
  `      // PART1-2: Atomic multi-table transition — encrypted_sessions status
      // change + p2p_sessions receiver binding now commit or roll back together.
      // A partial failure between the two statements previously left divergent
      // state (encrypted_sessions=TRANSFERRED but p2p_sessions without receiver).
      const transferredAt = new Date();
      const [updateResult] = await db.withTransaction(async (conn) => {
        const [res1] = await conn.execute(
          \`UPDATE encrypted_sessions 
           SET status = 'TRANSFERRED', receiver_id = ?, receiver_verified = TRUE, transferred_at = ?, updated_at = NOW()
           WHERE session_id = ? AND status = 'GRABBED'\`,
          [receiverUserId, transferredAt, stagingSessionId]
        );
        const [res2] = await conn.execute(
          \`UPDATE p2p_sessions SET receiver_uid = ? WHERE session_id = ? AND receiver_uid IS NULL\`,
          [String(receiverUserId), stagingSessionId]
        );
        return [res1, res2];
      });`
);

// ── 5. /complete: enforce deliveryChecksum against file_md5 ────────────────
must(
  '/complete enforces checksum',
  `    // Verify checksum matches (integrity check)
    const [sessions] = await pool.execute(
      \`SELECT file_md5 FROM encrypted_sessions WHERE session_id = ?\`,
      [stagingSessionId]
    );

    if (sessions.length === 0) {
      return err(res, 404, 'SESSION_NOT_FOUND', 'Transfer session not found');
    }`,
  `    // Verify checksum matches (integrity check)
    // PART1-1: enforcement now REAL — file_md5 is written at upload-staged and
    // compared here. Previously the column did not exist, so sessions[0].file_md5
    // was always undefined and every checksum "passed" silently.
    const [sessions] = await pool.execute(
      \`SELECT file_md5 FROM encrypted_sessions WHERE session_id = ?\`,
      [stagingSessionId]
    );

    if (sessions.length === 0) {
      return err(res, 404, 'SESSION_NOT_FOUND', 'Transfer session not found');
    }

    const storedMd5 = sessions[0].file_md5;
    if (storedMd5 && deliveryChecksum && storedMd5 !== deliveryChecksum) {
      console.warn(
        \`[TransferAPI] Delivery checksum mismatch: expected \${storedMd5}, got \${deliveryChecksum}\`
      );
      return err(res, 400, 'CHECKSUM_MISMATCH', 'Delivery integrity check failed — file corrupted in transit');
    }`
);

// ── 6. Idempotency-Key on /initiate ─────────────────────────────────────────
must(
  'idempotency store before /initiate',
  "// POST /api/v1/transfer/initiate\n// Initiate transfer after handshake verification",
  `// PART1-3: Idempotency-Key store for /initiate (single-instance in-memory).
// A retried /initiate with the same Idempotency-Key within 24h returns the
// original response instead of inserting a duplicate transfer_verification_pair.
const IDEMPOTENCY_TTL_MS   = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_MAX_KEYS = 1000;
const _initiateIdempotency = new Map();

function _idempotencyEvict() {
  const now = Date.now();
  for (const [k, v] of _initiateIdempotency.entries()) {
    if (v.expiresAt < now) _initiateIdempotency.delete(k);
  }
  while (_initiateIdempotency.size >= IDEMPOTENCY_MAX_KEYS) {
    _initiateIdempotency.delete(_initiateIdempotency.keys().next().value);
  }
}

function _idempotencyGet(storeKey) {
  const hit = _initiateIdempotency.get(storeKey);
  if (hit && hit.expiresAt > Date.now()) return hit.response;
  if (hit) _initiateIdempotency.delete(storeKey);
  return null;
}

// POST /api/v1/transfer/initiate
// Initiate transfer after handshake verification
// Supports Idempotency-Key header for retry safety`
);

must(
  'idempotency check + store in /initiate handler',
  `router.post('/initiate', verifyToken, async (req, res) => {
  try {
    const {
      stagingSessionId,
      distance,
      ultrasonicToken,
      biometricSha256,
    } = req.body;`,
  `router.post('/initiate', verifyToken, async (req, res) => {
  try {
    const {
      stagingSessionId,
      distance,
      ultrasonicToken,
      biometricSha256,
    } = req.body;

    // PART1-3: idempotency replay check
    const idemKey = (req.headers['idempotency-key'] || '').trim();
    const storeKey = idemKey ? \`\${req.user?.id || req.user?.uid}:\${idemKey}\` : null;
    if (storeKey) {
      _idempotencyEvict();
      const cached = _idempotencyGet(storeKey);
      if (cached) {
        console.log(\`[TransferAPI] /initiate idempotent replay for key \${idemKey.slice(0, 8)}…\`);
        return res.status(cached.status).json(cached.body);
      }
    }`
);

// Wrap the final ok() of /initiate with idempotency store. The response is
// the `return ok(res, { stagingSessionId, transferStatus: ... })` block.
must(
  'idempotency store on /initiate success',
  `    return ok(res, {
      stagingSessionId,
      transferStatus: 'TRANSFER_IN_PROGRESS',
      fileName: session.file_name,
      fileSizeBytes: session.file_size_bytes,
      message: 'Transfer initiated',
    });

  } catch (e) {
    console.error('[TransferAPI] Initiate transfer error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});`,
  `    // PART1-3: build the response once; cache under idempotency key if present
    const status = 200;
    const body = { status: 'ok', data: {
      stagingSessionId,
      transferStatus: 'TRANSFER_IN_PROGRESS',
      fileName: session.file_name,
      fileSizeBytes: session.file_size_bytes,
      message: 'Transfer initiated',
    }};
    if (storeKey) {
      _initiateIdempotency.set(storeKey, { response: { status, body }, expiresAt: Date.now() + IDEMPOTENCY_TTL_MS });
    }
    return res.status(status).json(body);

  } catch (e) {
    console.error('[TransferAPI] Initiate transfer error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});`
);

// ── 7. Fix second receiver_id on p2p_sessions (handshake route) ────────────
must(
  'handshake route receiver_id → receiver_uid',
  `      // Update session status
      await pool.execute(
        \`UPDATE p2p_sessions 
         SET status = 'COMPLETED', receiver_id = ?, receiver_accepted_at = NOW()
         WHERE session_id = ?\`,
        [receiverId, sessionId]
      );`,
  `      // PART1 fix: p2p_sessions uses receiver_uid, not receiver_id — the old
      // UPDATE silently affected 0 rows (column does not exist in canonical schema).
      await pool.execute(
        \`UPDATE p2p_sessions 
         SET status = 'COMPLETED', receiver_uid = ?, receiver_accepted_at = NOW()
         WHERE session_id = ?\`,
        [String(receiverId), sessionId]
      );`
);

fs.writeFileSync(FILE, src, 'utf8');  // saved with LF endings (Unix form)
console.log(`\nDone. ${applied} patch(es) applied.`);
