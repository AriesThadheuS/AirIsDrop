'use strict';

/**
 * ============================================================
 * AirIsDrop — Autonomous AI Agent Codebase Scanner & Audit Store
 * ============================================================
 * Security rules:
 *   - Strict workspace-root containment (blocks .. traversal & external paths).
 *   - Never reads or returns .env*, PEM, key, p12, tfvars, or credential files.
 *   - Persists redacted audit runs in MySQL (admin_agent_audit_runs) with
 *     in-memory ring-buffer fallback so refreshes preserve investigations.
 * ============================================================
 */

const fs = require('fs');
const path = require('path');
const pool = require('../config/mysql');

const WORKSPACE_ROOT = path.resolve(__dirname, '../..');
const IGNORED_DIRS = new Set(['node_modules', '.git', '.gemini', 'dist', 'build', 'coverage', 'tmp', 'uploads']);
const BLOCKED_FILE_RE = /(^\.env|\.(pem|key|p12|pfx|der|crt|tfvars)$|serviceaccount.*\.json$|credentials.*\.json$)/i;
const SCANNABLE_EXT_RE = /\.(js|cjs|mjs|html|css|sql|json|yml|yaml)$/i;
const MAX_SCAN_FILES = 250;

const _memoryHistory = [];
let _historyTableEnsured = false;

/**
 * Resolve a user-supplied folder path strictly inside WORKSPACE_ROOT.
 * Accepts relative paths ('server', 'public', '.') and Windows/POSIX workspace paths
 * (e.g. 'D:\\AirIsDrop', 'd:/AirIsDrop/server') even when running on Linux Render.
 * Strictly blocks traversal ('..'), null bytes, and out-of-workspace paths.
 */
function resolveSafeWorkspaceFolder(rawPath) {
  let input = String(rawPath || '.').trim().replace(/^["']|["']$/g, '') || '.';
  if (input.includes('\0')) {
    const err = new Error('Null byte in folderPath');
    err.code = 'INVALID_FOLDER_PATH';
    throw err;
  }

  const slashNorm = input.replace(/\\/g, '/').replace(/\/+$/, '') || '.';
  // Block any explicit traversal segments immediately
  if (slashNorm.split('/').some((seg) => seg === '..')) {
    const err = new Error('Folder path escapes AirIsDrop workspace root');
    err.code = 'PATH_OUTSIDE_WORKSPACE';
    throw err;
  }

  const workspaceName = path.basename(WORKSPACE_ROOT).toLowerCase(); // 'airisdrop'
  let mappedRel = slashNorm;

  // Map Windows PC workspace paths (D:\AirIsDrop, d:/AirIsDrop/server) cleanly on both Windows and Linux Render
  if (/^[a-zA-Z]:\//.test(slashNorm) || /^[a-zA-Z]:$/.test(slashNorm)) {
    const lower = slashNorm.toLowerCase();
    const match = lower.match(/^[a-z]:\/(?:[^/]+\/)*?airisdrop(?:\/(.*))?$/);
    if (!match) {
      const err = new Error(`Folder path '${input}' is outside AirIsDrop workspace root`);
      err.code = 'PATH_OUTSIDE_WORKSPACE';
      throw err;
    }
    mappedRel = match[1] ? match[1] : '.';
  }

  let candidate;
  if (path.isAbsolute(mappedRel) && !/^[a-zA-Z]:/.test(mappedRel)) {
    candidate = path.resolve(mappedRel);
  } else {
    candidate = path.resolve(WORKSPACE_ROOT, mappedRel);
  }

  const rel = path.relative(WORKSPACE_ROOT, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    const err = new Error('Folder path escapes AirIsDrop workspace root');
    err.code = 'PATH_OUTSIDE_WORKSPACE';
    throw err;
  }
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) {
    const err = new Error(`Directory not found inside workspace '${workspaceName}': ${rel || '.'}`);
    err.code = 'FOLDER_NOT_FOUND';
    throw err;
  }

  const realRoot = fs.realpathSync(WORKSPACE_ROOT);
  const realTarget = fs.realpathSync(candidate);
  const realRel = path.relative(realRoot, realTarget);
  if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
    const err = new Error('Symlinked folder escapes AirIsDrop workspace root');
    err.code = 'PATH_OUTSIDE_WORKSPACE';
    throw err;
  }

  return {
    absPath: realTarget,
    relPath: realRel ? realRel.replace(/\\/g, '/') : '.',
    normalizedInput: slashNorm,
  };
}

/**
 * Build a 14+ yr Principal-grade structured prompt for a folder or specific node.
 */
function buildEnhancedAgentPrompt({ folderPath = '.', node = null, scan = {}, readiness = {}, faults = [] } = {}) {
  const nodeId = node?.id || 'workspace';
  const nodeLabel = node?.label || nodeId;
  const activeFault = (faults || []).find((f) => f.nodeId === nodeId) || null;
  const deps = readiness?.dependencies || {};

  let expectedGreen = `All nodes in '${folderPath}' healthy, /health/ready=200, requireAdminPortal RBAC enforced, Deadfall 0 CULPRIT.`;
  let actualDrift = activeFault ? `[RED] ${activeFault.code}: ${activeFault.message}` : (node?.fault ? `[RED] ${node.reason || 'Fault detected'}` : 'GREEN (no active drift detected)');
  let rootCauseBreakdown = 'Code/wiring verified in repository; check live Render environment variables if drift persists.';
  let remediationSteps = [
    `1. Inspect ${node?.file || folderPath} (${node?.symbol || nodeId}).`,
    '2. Verify /health/ready parity with /admin Node Inspector and run full regression suite.',
  ];

  if (nodeId === 'staging-store') {
    expectedGreen = 'stagingAdapter.getStagingStatus() reports durable=true (DURABLE_GCS or DURABLE_S3), zero STAGING_MEMORY_FALLBACK, and kill -9 pod recovery = 0 data loss.';
    actualDrift = deps.staging?.durable
      ? `GREEN (${deps.staging.status})`
      : `RED STAGING_MEMORY_FALLBACK (backend=${deps.staging?.backend || 'memory'}, durable=false) — restarts drop staged blobs.`;
    rootCauseBreakdown = 'Config/Env Drift: STAGING_S3_BUCKET or STAGING_GCS_BUCKET (+ credentials) is unset on Render srv-dc6fr497lnhs73f1e7hg. Code wiring in server/storage/stagingAdapter.js and server/routes/transferRoutes.js is already implemented.';
    remediationSteps = [
      '1. Set STAGING_GCS_BUCKET (+ service account JSON) or STAGING_S3_BUCKET (+ AWS credentials) and STAGING_FAIL_CLOSED_IN_PROD=true in Render Environment.',
      '2. Trigger Manual Deploy on Render srv-dc6fr497lnhs73f1e7hg.',
      '3. Verify /health/ready reports staging.durable=true while preserving Atomic max_downloads CAS UPDATE and Dual-identity SQL.',
    ];
  } else if (nodeId === 'ws-signal') {
    expectedGreen = 'REDIS_ENABLED=true + REDIS_URL configured -> @socket.io/redis-adapter attached (MULTI_POD_REDIS) + atomic Redis INCR nonces.';
    actualDrift = deps.signaling?.status === 'MULTI_POD_REDIS'
      ? 'GREEN (MULTI_POD_REDIS)'
      : `RED REDIS_SINGLE_POD (redis=${deps.redis?.status || 'DEGRADED_MEMORY_FALLBACK'}) — signaling & nonces fall back to process-local Map.`;
    rootCauseBreakdown = 'Config/Env Drift: REDIS_ENABLED=true and/or REDIS_URL is missing on Render srv-dc6fr497lnhs73f1e7hg. Code wiring in server/routes/socketSignaling.js and server/services/biometricTelemetry.js (INCR) is already implemented.';
    remediationSteps = [
      '1. Provision managed Redis (e.g. Upstash/Render Key Value) and set REDIS_ENABLED=true + REDIS_URL in Render Environment.',
      '2. Trigger Manual Deploy on Render srv-dc6fr497lnhs73f1e7hg.',
      '3. Verify /health/ready reports redis.status=UP and signaling.status=MULTI_POD_REDIS.',
    ];
  }

  const exactCommands = [
    'npm run ci:verify-pipeline',
    'npm run test:staging',
    'npm run test:redis',
    'node server/tests/admin_audit_console.test.cjs',
    'node server/tests/deadfall_adversarial_audit.test.cjs',
    'curl -sS https://airisdrop-1.onrender.com/health/ready',
  ];

  return [
    `Act as a Principal Full-Stack Security, Distributed Systems & Reliability Architect (14+ yrs) on AirIsDrop.`,
    `Scope: folder='${folderPath}' (${scan.filesCount || 0} files, ${(scan.routes || []).length} routes) | target='${nodeLabel} (${nodeId})'`,
    `EXPECTED_GREEN_STATE: ${expectedGreen}`,
    `ACTUAL_RED_DRIFT: ${actualDrift}`,
    `ROOT_CAUSE_BREAKDOWN: ${rootCauseBreakdown}`,
    `SMART_14YR_REMEDIATION_STEPS:\n${remediationSteps.join('\n')}`,
    `EXACT_COMMANDS:\n${exactCommands.join('\n')}`,
    `INVARIANTS: Never expose raw API keys/secrets; preserve requireAdminPortal RBAC (401/403), parameterized SQL (WHERE id = ? OR firebase_uid = ?), utf8mb4_0900_ai_ci, and Deadfall 0 CULPRIT.`,
  ].join('\n\n');
}

/**
 * Scan the validated folder for redacted files, Express routes, guards, SQL tables & imports.
 */
function scanWorkspaceFolder(rawPath = '.') {
  const { absPath, relPath } = resolveSafeWorkspaceFolder(rawPath);
  const files = [];
  const routes = [];
  const tables = new Set();
  const guards = new Set();
  const imports = [];

  function walk(dir) {
    if (files.length >= MAX_SCAN_FILES) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const ent of entries) {
      if (files.length >= MAX_SCAN_FILES) break;
      if (ent.isDirectory()) {
        if (IGNORED_DIRS.has(ent.name)) continue;
        walk(path.join(dir, ent.name));
        continue;
      }
      if (!ent.isFile()) continue;
      if (BLOCKED_FILE_RE.test(ent.name)) continue;
      if (!SCANNABLE_EXT_RE.test(ent.name)) continue;

      const full = path.join(dir, ent.name);
      const fileRel = path.relative(WORKSPACE_ROOT, full).replace(/\\/g, '/');
      let size = 0;
      let content = '';
      try {
        const st = fs.statSync(full);
        size = st.size;
        if (size <= 256 * 1024) {
          content = fs.readFileSync(full, 'utf8');
        }
      } catch (_) {
        continue;
      }

      files.push({ path: fileRel, sizeBytes: size });

      if (/\.(js|cjs)$/i.test(ent.name) && content) {
        const routeRe = /router\.(get|post|put|delete|patch)\s*\(\s*['"`]([^'"`]+)['"`]/g;
        let m;
        while ((m = routeRe.exec(content)) !== null && routes.length < 120) {
          routes.push({ method: m[1].toUpperCase(), path: m[2], file: fileRel });
        }
        if (content.includes('requireAdminPortal')) guards.add('requireAdminPortal');
        if (content.includes('verifyToken')) guards.add('verifyToken');
        if (content.includes('WHERE id = ? OR firebase_uid = ?')) guards.add('dual-identity-sql');
        if (content.includes('download_count < max_downloads')) guards.add('atomic-max-downloads-cas');
        if (content.includes('timingSafeTokenEqual')) guards.add('timingSafeTokenEqual');

        const reqRe = /require\s*\(\s*['"`](\.[^'"`]+)['"`]\s*\)/g;
        let r;
        while ((r = reqRe.exec(content)) !== null && imports.length < 120) {
          imports.push({ from: fileRel, target: r[1] });
        }
      }

      if (/\.(js|sql)$/i.test(ent.name) && content) {
        const tblRe = /\b(?:FROM|INTO|UPDATE|CREATE TABLE(?:\s+IF NOT EXISTS)?)\s+`?([a-z_][a-z0-9_]{2,48})`?/gi;
        let t;
        while ((t = tblRe.exec(content)) !== null && tables.size < 40) {
          const tbl = t[1].toLowerCase();
          if (!['select', 'where', 'values', 'table', 'set', 'index'].includes(tbl)) {
            tables.add(tbl);
          }
        }
      }
    }
  }

  walk(absPath);

  return {
    folderPath: relPath,
    scannedAt: new Date().toISOString(),
    filesCount: files.length,
    truncated: files.length >= MAX_SCAN_FILES,
    files,
    routes,
    guards: [...guards],
    tables: [...tables],
    imports: imports.slice(0, 60),
  };
}

async function _ensureHistoryTable() {
  if (_historyTableEnsured) return true;
  try {
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS admin_agent_audit_runs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        run_id VARCHAR(64) NOT NULL UNIQUE,
        folder_path VARCHAR(255) NOT NULL,
        provider VARCHAR(32) NOT NULL,
        model_used VARCHAR(96) NOT NULL,
        slot_number INT DEFAULT NULL,
        provenance VARCHAR(48) NOT NULL,
        red_node_count INT NOT NULL DEFAULT 0,
        findings_json JSON NOT NULL,
        generated_prompt TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_agent_runs_created (created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
    `);
    _historyTableEnsured = true;
    return true;
  } catch (_) {
    return false;
  }
}

async function recordAuditRun(run = {}) {
  const entry = {
    runId: String(run.runId || `agent_${Date.now()}`),
    folderPath: String(run.folderPath || '.').slice(0, 255),
    provider: String(run.provider || 'deterministic').slice(0, 32),
    modelUsed: String(run.modelUsed || 'deterministic').slice(0, 96),
    slotNumber: Number.isInteger(run.slotNumber) ? run.slotNumber : null,
    provenance: String(run.provenance || 'deterministic-fallback').slice(0, 48),
    redNodeCount: Number(run.redNodeCount || 0),
    findings: Array.isArray(run.findings) ? run.findings.slice(0, 12) : [],
    generatedPrompt: String(run.generatedPrompt || '').slice(0, 4000),
    createdAt: run.createdAt || new Date().toISOString(),
  };

  _memoryHistory.unshift(entry);
  if (_memoryHistory.length > 25) _memoryHistory.pop();

  const dbReady = await _ensureHistoryTable();
  if (dbReady) {
    try {
      await pool.execute(
        `INSERT INTO admin_agent_audit_runs
          (run_id, folder_path, provider, model_used, slot_number, provenance, red_node_count, findings_json, generated_prompt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          entry.runId,
          entry.folderPath,
          entry.provider,
          entry.modelUsed,
          entry.slotNumber,
          entry.provenance,
          entry.redNodeCount,
          JSON.stringify(entry.findings),
          entry.generatedPrompt,
        ]
      );
      entry.persistedToDb = true;
    } catch (_) {
      entry.persistedToDb = false;
    }
  } else {
    entry.persistedToDb = false;
  }
  return entry;
}

async function getAuditHistory(limit = 10) {
  const safeLimit = Math.max(1, Math.min(25, Number(limit) || 10));
  const dbReady = await _ensureHistoryTable();
  if (dbReady) {
    try {
      const [rows] = await pool.execute(
        `SELECT run_id, folder_path, provider, model_used, slot_number, provenance, red_node_count, findings_json, generated_prompt, created_at
         FROM admin_agent_audit_runs
         ORDER BY id DESC
         LIMIT ?`,
        [safeLimit]
      );
      if (Array.isArray(rows) && rows.length > 0) {
        return rows.map((r) => {
          let findings = [];
          try {
            findings = typeof r.findings_json === 'string' ? JSON.parse(r.findings_json) : (r.findings_json || []);
          } catch (_) {}
          return {
            runId: r.run_id,
            folderPath: r.folder_path,
            provider: r.provider,
            modelUsed: r.model_used,
            slotNumber: r.slot_number,
            provenance: r.provenance,
            redNodeCount: Number(r.red_node_count || 0),
            findings,
            generatedPrompt: r.generated_prompt,
            createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
            persistedToDb: true,
          };
        });
      }
    } catch (_) {}
  }
  return _memoryHistory.slice(0, safeLimit);
}

function _resetHistoryForTests() {
  _memoryHistory.length = 0;
  _historyTableEnsured = false;
}

module.exports = {
  WORKSPACE_ROOT,
  resolveSafeWorkspaceFolder,
  scanWorkspaceFolder,
  buildEnhancedAgentPrompt,
  recordAuditRun,
  getAuditHistory,
  _resetHistoryForTests,
};
