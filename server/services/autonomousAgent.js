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
 * Accepts relative paths ('server', 'public', '.') or workspace-rooted paths ('d:\\AirIsDrop\\server').
 */
function resolveSafeWorkspaceFolder(rawPath) {
  const input = String(rawPath || '.').trim() || '.';
  if (input.includes('\0')) {
    const err = new Error('Null byte in folderPath');
    err.code = 'INVALID_FOLDER_PATH';
    throw err;
  }

  let candidate;
  if (path.isAbsolute(input)) {
    candidate = path.resolve(input);
  } else {
    candidate = path.resolve(WORKSPACE_ROOT, input);
  }

  const rel = path.relative(WORKSPACE_ROOT, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    const err = new Error('Folder path escapes AirIsDrop workspace root');
    err.code = 'PATH_OUTSIDE_WORKSPACE';
    throw err;
  }
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) {
    const err = new Error(`Directory not found inside workspace: ${rel || '.'}`);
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
  };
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
  recordAuditRun,
  getAuditHistory,
  _resetHistoryForTests,
};
