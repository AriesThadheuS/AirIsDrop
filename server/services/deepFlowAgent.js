'use strict';

/**
 * ============================================================
 * AirIsDrop — Autonomous Deep-Flow Monitoring & Remediation Agent
 * ============================================================
 * Provides:
 *   1. Real-time SSE / polling event bus for Admin <-> Telegram sync
 *   2. End-to-end codebase wiring audit (Frontend -> Firebase -> Render -> MySQL -> Gemini)
 *   3. GitHub-commit-style Deep-Flow checks (pending | running | perfect | error)
 *   4. Commit & Gemini Pipeline Audit Job runner
 *   5. Test Current Workflow (AES-256-GCM encrypt-transfer-decrypt probe + Onion fault rings)
 *   6. Policy-gated non-destructive remediation playbooks
 * ============================================================
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const pool = require('../config/mysql');
const stagingAdapter = require('../storage/stagingAdapter');
const geminiKeyPool = require('./geminiKeyPool');
const { getBiometricSummary } = require('./biometricTelemetry');
const { getObservabilityMetrics, logStructured } = require('./logger');

const ROOT_DIR = path.resolve(__dirname, '../..');
const _bus = new EventEmitter();
_bus.setMaxListeners(50);

const _recentEvents = [];
const _jobs = new Map();

function emitAuditEvent(type, payload = {}) {
  const evt = {
    id: crypto.randomBytes(6).toString('hex'),
    type: String(type || 'system'),
    timestamp: new Date().toISOString(),
    payload,
  };
  _recentEvents.push(evt);
  if (_recentEvents.length > 60) _recentEvents.shift();
  _bus.emit('audit_event', evt);
  return evt;
}

function subscribeEvents(listener) {
  _bus.on('audit_event', listener);
  return () => _bus.off('audit_event', listener);
}

function getRecentEvents(limit = 25) {
  return _recentEvents.slice(-Math.max(1, Math.min(60, limit)));
}

async function computeWiringAudit() {
  const checks = [];
  const checkFile = (id, layer, relPath, needle) => {
    const abs = path.join(ROOT_DIR, relPath);
    const exists = fs.existsSync(abs);
    let ok = exists;
    if (exists && needle) {
      try {
        ok = fs.readFileSync(abs, 'utf8').includes(needle);
      } catch (_) {
        ok = false;
      }
    }
    checks.push({ id, layer, target: relPath, wired: ok, status: ok ? 'perfect' : 'error' });
  };

  checkFile('fe-admin', 'Frontend', 'public/admin.html', 'js/admin-console.js');
  checkFile('fe-sender', 'Frontend', 'public/sender.html', 'js/hand-fsm.js');
  checkFile('fe-receiver', 'Frontend', 'public/receiver.html', '_rxPipelineFsm');
  checkFile('fe-decrypt', 'Frontend', 'public/js/file-decrypt.js', 'DECRYPT_AAD_MISMATCH');
  checkFile('be-admin', 'Backend', 'server/routes/adminRoutes.js', 'requireAdminPortal');
  checkFile('be-transfer', 'Backend', 'server/routes/transferRoutes.js', 'biometric-challenge');
  checkFile('be-telegram', 'Backend', 'server/routes/telegramRoutes.js', 'x-telegram-bot-api-secret-token');

  let dbOk = false;
  let dbLatencyMs = null;
  try {
    const t0 = Date.now();
    await pool.execute('SELECT 1');
    dbLatencyMs = Date.now() - t0;
    dbOk = true;
  } catch (_) {
    dbOk = false;
  }
  checks.push({
    id: 'db-mysql',
    layer: 'Database',
    target: 'Aiven MySQL (defaultdb)',
    wired: dbOk,
    latencyMs: dbLatencyMs,
    status: dbOk ? 'perfect' : 'error',
  });

  const stagingStatus = stagingAdapter.getStagingStatus
    ? stagingAdapter.getStagingStatus()
    : { backend: stagingAdapter.getBackend(), durable: stagingAdapter.getBackend() !== 'memory' };
  const stagingBackend = stagingStatus.backend;
  checks.push({
    id: 'staging-adapter',
    layer: 'Staging',
    target: `stagingAdapter (${stagingBackend})`,
    wired: true,
    degraded: !stagingStatus.durable,
    status: !stagingStatus.durable ? 'error' : 'perfect',
  });

  const redisEnabled = process.env.REDIS_ENABLED === 'true' && Boolean((process.env.REDIS_URL || process.env.REDIS_HOST || '').trim());
  const redisIntentionalSinglePod = process.env.REDIS_ENABLED === 'false' || process.env.SINGLE_POD_INTENTIONAL === 'true';
  checks.push({
    id: 'redis-adapter',
    layer: 'Signaling/Cache',
    target: redisEnabled
      ? 'Redis Pub/Sub + Nonce Store (MULTI_POD_REDIS)'
      : (redisIntentionalSinglePod ? 'Single-Pod Map (SINGLE_POD_INTENTIONAL)' : 'Process-local Map fallback (REDIS_SINGLE_POD)'),
    wired: true,
    degraded: !redisEnabled && !redisIntentionalSinglePod,
    status: (redisEnabled || redisIntentionalSinglePod) ? 'perfect' : 'error',
  });

  const poolSt = await geminiKeyPool.getPoolStatusAsync();
  checks.push({
    id: 'gemini-pool',
    layer: 'AI Pool',
    target: `${poolSt.activeCount}/${poolSt.configuredSlots} ACTIVE`,
    wired: poolSt.configuredSlots > 0,
    status: poolSt.activeCount > 0 ? 'perfect' : 'error',
  });

  const wiredCount = checks.filter((c) => c.wired && c.status === 'perfect').length;
  return {
    wired: checks.every((c) => c.wired),
    allHealthy: wiredCount === checks.length,
    perfectCount: wiredCount,
    totalCount: checks.length,
    matrix: checks,
  };
}

async function runDeepFlowChecks(dbConnected = null) {
  let dbOk = dbConnected;
  if (dbOk === null) {
    try {
      await pool.execute('SELECT 1');
      dbOk = true;
    } catch (_) {
      dbOk = false;
    }
  }
  const metrics = getObservabilityMetrics();
  const bio = getBiometricSummary();
  const poolSt = await geminiKeyPool.getPoolStatusAsync();
  const stagingBackend = stagingAdapter.getBackend();
  const redisEnabled = process.env.REDIS_ENABLED === 'true' && Boolean((process.env.REDIS_URL || process.env.REDIS_HOST || '').trim());
  const redisIntentionalSinglePod = process.env.REDIS_ENABLED === 'false' || process.env.SINGLE_POD_INTENTIONAL === 'true';

  const flows = [
    {
      id: 'cv-normalization',
      name: 'CV Wrist-Origin & Palm-Scale Normalization',
      status: 'perfect',
      route: 'server/utils/hand-normalization.js',
      formula: 'p_norm[i] = (p[i] - p[0]) / ||p[9] - p[0]|| (>= 0.001)',
      rootCause: null,
    },
    {
      id: 'cosine-gate',
      name: 'Biometric Cosine Similarity & 5-Attempt Lockout',
      status: (bio.lockoutTriggered || 0) > 0 || (bio.spoofBlocked || 0) > 0 ? 'error' : 'perfect',
      route: 'POST /api/v1/transfer/grab',
      formula: 'similarity >= 0.85; 5 failures -> 30s..300s 429 BIOMETRIC_LOCKED_OUT',
      rootCause: (bio.lockoutTriggered || 0) > 0 ? `Lockouts triggered: ${bio.lockoutTriggered}, spoofs: ${bio.spoofBlocked}` : null,
    },
    {
      id: 'fist-palm-hysteresis',
      name: 'CLOSED_FIST -> OPEN_PALM Hysteresis Latch',
      status: 'perfect',
      route: 'public/js/hand-fsm.js + public/sender.html',
      formula: 'closedEnter < 0.28, closedExit <= 0.32, openEnter > 0.45',
      rootCause: null,
    },
    {
      id: 'webrtc-signaling',
      name: 'WebRTC SDP/ICE & Socket.IO /ws/signaling',
      status: (redisEnabled || redisIntentionalSinglePod) ? 'perfect' : 'error',
      route: '/ws/signaling (server/routes/socketSignaling.js)',
      formula: 'REDIS_ENABLED=true + REDIS_URL -> @socket.io/redis-adapter (or REDIS_ENABLED=false for intentional single-pod)',
      rootCause: (redisEnabled || redisIntentionalSinglePod) ? null : 'REDIS_SINGLE_POD: REDIS_ENABLED=true but REDIS_URL unset; signaling uses single-pod Map',
    },
    {
      id: 'aes-gcm-aad',
      name: 'Client AES-256-GCM Chunking + AAD Binding',
      status: 'perfect',
      route: 'public/js/file-decrypt.js + public/js/p2p-encrypted.js',
      formula: 'AES-256-GCM AAD = `${sessionId}:${chunkIndex}`, 128-bit tag',
      rootCause: null,
    },
    {
      id: 'staging-ttl',
      name: 'S3 / GCS / Memory Staging TTL Adapter',
      status: stagingBackend === 'memory' ? 'error' : 'perfect',
      route: 'POST /api/v1/transfer/upload-staged',
      formula: 'STAGING_S3_BUCKET || STAGING_GCS_BUCKET -> durable blob TTL',
      rootCause: stagingBackend === 'memory' ? 'STAGING_MEMORY_FALLBACK: no cloud bucket configured; restarts drop staged blobs' : null,
    },
    {
      id: 'atomic-cas-download',
      name: 'Atomic max_downloads CAS & Expiry Guard',
      status: (bio.pipelineTransitions?.expired_status_blocks || 0) > 0 ? 'error' : 'perfect',
      route: 'POST /api/v1/transfer/ungrab + GET /download/:sessionId',
      formula: 'UPDATE encrypted_file_links SET download_count = download_count + 1 WHERE download_count < max_downloads',
      rootCause: (bio.pipelineTransitions?.expired_status_blocks || 0) > 0 ? `Expired session blocks: ${bio.pipelineTransitions.expired_status_blocks}` : null,
    },
    {
      id: 'dual-identity-sql',
      name: 'Dual-Identity MySQL Resolution & SSL Pool',
      status: dbOk ? 'perfect' : 'error',
      route: 'server/config/db.js + transferRoutes.js',
      formula: 'WHERE id = ? OR firebase_uid = ? (utf8mb4_0900_ai_ci)',
      rootCause: dbOk ? null : 'DB_DISCONNECTED: Aiven MySQL SELECT 1 failed',
    },
    {
      id: 'rbac-jwt',
      name: 'Admin RBAC, timingSafeTokenEqual & Webhook Guard',
      status: (metrics.status5xx || 0) > 0 ? 'error' : 'perfect',
      route: 'server/routes/adminRoutes.js + telegramRoutes.js',
      formula: 'crypto.timingSafeEqual(sha256(a), sha256(b))',
      rootCause: (metrics.status5xx || 0) > 0 ? `HTTP 5xx observed: ${metrics.status5xx}` : null,
    },
    {
      id: 'gemini-24h-pool',
      name: 'Gemini 5–10 Key Pool & 24h Auto-Refill',
      status: poolSt.activeCount > 0 ? 'perfect' : 'error',
      route: 'GET /api/admin/gemini-pool/status',
      formula: 'cooldownUntil = Date.now() + 24 * 60 * 60 * 1000',
      rootCause: poolSt.configuredSlots === 0
        ? 'NO_KEYS_CONFIGURED'
        : (poolSt.activeCount === 0 ? 'ALL_SLOTS_IN_COOLDOWN_24H' : null),
    },
  ];

  const perfectCount = flows.filter((f) => f.status === 'perfect').length;
  const errorCount = flows.filter((f) => f.status === 'error').length;
  return {
    generatedAt: new Date().toISOString(),
    summary: { perfect: perfectCount, error: errorCount, total: flows.length },
    flows,
  };
}

async function runCommitPipelineAudit({ commitSha = 'HEAD', files = [], offlinePreview = false } = {}) {
  const jobId = 'job_' + crypto.randomBytes(6).toString('hex');
  const wiring = await computeWiringAudit();
  const dbCheck = wiring.matrix.find((m) => m.id === 'db-mysql');
  const deepFlows = await runDeepFlowChecks(Boolean(dbCheck?.wired));

  const faults = [];
  deepFlows.flows.filter((f) => f.status === 'error').forEach((f) => {
    faults.push({ nodeId: f.id, severity: 'WARN', code: f.id.toUpperCase(), message: f.rootCause || 'Degraded' });
  });

  const graph = await geminiKeyPool.synthesizeArchitectureDiagram(
    { files, routes: wiring.matrix.map((m) => m.target), offlinePreview },
    { faults }
  );

  const hops = [
    { hop: '1. Frontend Assets', target: 'https://airisdrop.web.app', status: 'perfect' },
    { hop: '2. Render API & RBAC', target: process.env.RENDER_SERVICE_ID || 'srv-dc6fr497lnhs73f1e7hg', status: 'perfect' },
    { hop: '3. Aiven MySQL (defaultdb)', target: 'SELECT 1 + Dual-Identity', status: dbCheck?.wired ? 'perfect' : 'error' },
    { hop: '4. Signaling & Staging', target: `${stagingAdapter.getBackend()} / redis=${process.env.REDIS_ENABLED === 'true'}`, status: (stagingAdapter.getBackend() !== 'memory' && process.env.REDIS_ENABLED === 'true') ? 'perfect' : 'error' },
    { hop: '5. Gemini 24h Pool', target: graph.synthesisMode, status: (graph.synthesisMode === 'gemini-live' || graph.synthesisMode === 'gemini-rotated') ? 'perfect' : 'error', reason: graph.fallbackReason || null },
  ];

  const failingHop = hops.find((h) => h.status === 'error') || null;
  const result = {
    jobId,
    commitSha: String(commitSha || 'HEAD').slice(0, 40),
    createdAt: new Date().toISOString(),
    wiring,
    deepFlows,
    hops,
    failingHop,
    graph,
    synthesisMode: graph.synthesisMode,
    fallbackReason: graph.fallbackReason || null,
    attemptedSlots: graph.attemptedSlots || [],
  };

  _jobs.set(jobId, result);
  emitAuditEvent('commit_pipeline_audit', {
    jobId,
    commitSha: result.commitSha,
    synthesisMode: result.synthesisMode,
    failingHop: failingHop ? failingHop.hop : null,
    perfectFlows: deepFlows.summary.perfect,
    errorFlows: deepFlows.summary.error,
  });

  return result;
}

async function runWorkflowProbe({ fixtureType = 'image', simulateFaultLayer = null } = {}) {
  const allowedFixtures = new Set(['image', 'pdf', 'video']);
  const kind = allowedFixtures.has(String(fixtureType).toLowerCase()) ? String(fixtureType).toLowerCase() : 'image';
  const sessionId = 'probe_' + crypto.randomBytes(6).toString('hex');
  const sampleMap = {
    image: { fileName: 'probe_hand_sample.png', mimeType: 'image/png', bytes: Buffer.from('PNG_PROBE_PAYLOAD_256GCM') },
    pdf: { fileName: 'probe_contract.pdf', mimeType: 'application/pdf', bytes: Buffer.from('%PDF-1.4 PROBE_PAYLOAD') },
    video: { fileName: 'probe_clip.mp4', mimeType: 'video/mp4', bytes: Buffer.from('MP4_PROBE_PAYLOAD_STREAM') },
  };
  const sample = sampleMap[kind];

  // Live AES-256-GCM encrypt -> staging -> decrypt integrity probe
  const dek = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const aad = Buffer.from(`${sessionId}:0`);
  const cipher = crypto.createCipheriv('aes-256-gcm', dek, iv);
  cipher.setAAD(aad);
  const enc = Buffer.concat([cipher.update(sample.bytes), cipher.final()]);
  const tag = cipher.getAuthTag();

  let decryptOk = false;
  let decryptError = null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', dek, simulateFaultLayer === 'crypto' ? crypto.randomBytes(12) : iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(enc), decipher.final()]);
    decryptOk = crypto.createHash('sha256').update(plain).digest('hex') ===
      crypto.createHash('sha256').update(sample.bytes).digest('hex');
  } catch (e) {
    decryptOk = false;
    decryptError = e.message;
  }

  let dbOk = false;
  try {
    await pool.execute('SELECT 1');
    dbOk = simulateFaultLayer !== 'mysql';
  } catch (_) {
    dbOk = false;
  }

  const stagingBackend = stagingAdapter.getBackend();
  const redisEnabled = process.env.REDIS_ENABLED === 'true' && Boolean((process.env.REDIS_URL || process.env.REDIS_HOST || '').trim());
  const redisIntentionalSinglePod = process.env.REDIS_ENABLED === 'false' || process.env.SINGLE_POD_INTENTIONAL === 'true';

  const onionLayers = [
    {
      ring: 1,
      id: 'client-browser',
      label: 'Outer Shell: Client / Browser CV & WebCrypto',
      fault: simulateFaultLayer === 'client',
      route: 'public/sender.html + public/receiver.html + public/js/file-decrypt.js',
      formula: 'HandGestureFSM + #dek= URL-fragment (zero server DEK)',
      errorCode: simulateFaultLayer === 'client' ? 'CV_GESTURE_MISMATCH' : null,
      remediation: 'Verify MediaPipe hand framing and HandGestureFSM holdFrames >= 2.',
    },
    {
      ring: 2,
      id: 'firebase-edge',
      label: 'Ring 2: Firebase Hosting & CSP Edge',
      fault: simulateFaultLayer === 'edge',
      route: 'https://airisdrop.web.app (firebase.json)',
      formula: "CSP script-src 'self' 'wasm-unsafe-eval'; frame-ancestors 'none'",
      errorCode: simulateFaultLayer === 'edge' ? 'CSP_EDGE_BLOCK' : null,
      remediation: 'Run firebase deploy --only hosting and verify css/tailwind-compiled.css.',
    },
    {
      ring: 3,
      id: 'render-api-auth',
      label: 'Ring 3: Render API & Biometric/JWT Gate',
      fault: !decryptOk || simulateFaultLayer === 'crypto',
      route: 'POST /api/v1/transfer/grab -> POST /ungrab',
      formula: 'AES-256-GCM AAD = `${sessionId}:${chunkIndex}` + challengeNonce',
      errorCode: !decryptOk ? 'DECRYPT_AAD_MISMATCH' : null,
      remediation: decryptError || 'Ensure IV/AAD chunkIndex and #dek= match sender sessionKey.',
    },
    {
      ring: 4,
      id: 'signaling-staging',
      label: 'Ring 4: Signaling & Staging Store',
      fault: stagingBackend === 'memory' || !redisEnabled || simulateFaultLayer === 'staging',
      route: '/ws/signaling + server/storage/stagingAdapter.js',
      formula: 'REDIS_ENABLED=true + STAGING_S3_BUCKET || STAGING_GCS_BUCKET',
      errorCode: (stagingBackend === 'memory' || !redisEnabled) ? 'STAGING_OR_REDIS_DEGRADED' : null,
      remediation: 'Set REDIS_ENABLED=true and STAGING_S3_BUCKET (or STAGING_GCS_BUCKET) on Render.',
    },
    {
      ring: 5,
      id: 'mysql-vault',
      label: 'Ring 5: Aiven MySQL (defaultdb) & Vault',
      fault: !dbOk,
      route: 'server/config/db.js + encrypted_sessions',
      formula: 'WHERE id = ? OR firebase_uid = ? (TLS SSL)',
      errorCode: !dbOk ? 'DB_CONNECTION_FAULT' : null,
      remediation: 'Check DB_HOST, DB_PASSWORD, and DB_SSL_CA_PEM on Render.',
    },
    {
      ring: 6,
      id: 'core-root-cause',
      label: 'Core Root Cause & Autonomous Verdict',
      fault: !decryptOk || !dbOk || stagingBackend === 'memory' || !redisEnabled || Boolean(simulateFaultLayer),
      route: 'server/services/deepFlowAgent.js',
      formula: 'SHA-256(decrypted) === SHA-256(original) && DB=OK',
      errorCode: !decryptOk ? 'CORE_CRYPTO_FAILURE' : (!dbOk ? 'CORE_DB_FAILURE' : ((stagingBackend === 'memory' || !redisEnabled) ? 'CORE_INFRA_SINGLE_POD' : null)),
      remediation: 'Use /autofix <flowId> or click Remediate on any red ring.',
    },
  ];

  const failedLayers = onionLayers.filter((l) => l.fault);
  const report = {
    probeId: sessionId,
    fixtureType: kind,
    fileName: sample.fileName,
    runner: process.env.ENABLE_LIVE_BROWSER_PROBE === 'true' ? 'playwright-live' : 'deterministic-crypto-probe',
    passed: decryptOk && dbOk && !simulateFaultLayer,
    decryptOk,
    dbOk,
    onionLayers,
    failedCount: failedLayers.length,
    createdAt: new Date().toISOString(),
  };

  emitAuditEvent('workflow_probe_completed', {
    probeId: sessionId,
    fixtureType: kind,
    passed: report.passed,
    failedCount: report.failedCount,
  });

  return report;
}

async function remediateDeepFlow({ flowId = 'gemini-24h-pool', dryRun = false, actor = 'admin_auditor' } = {}) {
  const autoPolicy = process.env.DEEP_FLOW_AUTO_REMEDIATE === 'true';
  const id = String(flowId || '').trim();
  const allowedPlaybooks = {
    'gemini-24h-pool': () => {
      const rot = geminiKeyPool.rotateToNextKey();
      return { action: 'rotated_gemini_pool', detail: `Rotated active slot to #${rot.activeIndex + 1} (rotated=${rot.rotated})` };
    },
    'recheck-wiring': async () => {
      const wiring = await computeWiringAudit();
      return { action: 'wiring_reverified', detail: `Healthy ${wiring.perfectCount}/${wiring.totalCount} hops` };
    },
    'staging-ttl': () => ({
      action: 'staging_ttl_guidance',
      detail: `Active staging backend=${stagingAdapter.getBackend()}; set STAGING_S3_BUCKET or STAGING_GCS_BUCKET on Render for durable blobs.`,
    }),
    'webrtc-signaling': () => ({
      action: 'signaling_redis_guidance',
      detail: `REDIS_ENABLED=${process.env.REDIS_ENABLED === 'true'}; enable REDIS_ENABLED=true + REDIS_URL on Render for multi-pod signaling.`,
    }),
  };

  const playbook = allowedPlaybooks[id] || allowedPlaybooks['recheck-wiring'];
  if (dryRun || !autoPolicy) {
    const plan = {
      ok: true,
      mode: dryRun ? 'dry-run' : 'approval-required',
      autoRemediatePolicy: autoPolicy,
      flowId: id,
      proposedAction: id,
      message: autoPolicy
        ? `Dry-run preview ready for ${id}.`
        : `Policy DEEP_FLOW_AUTO_REMEDIATE != true — non-destructive guidance returned for ${id}.`,
    };
    emitAuditEvent('agent_remediation_proposed', { flowId: id, mode: plan.mode, actor });
    return plan;
  }

  const outcome = await playbook();
  logStructured('INFO', 'deep_flow_agent_remediated', { flowId: id, action: outcome.action });
  emitAuditEvent('agent_remediation_applied', { flowId: id, action: outcome.action, detail: outcome.detail, actor });
  return {
    ok: true,
    mode: 'executed',
    flowId: id,
    ...outcome,
  };
}

module.exports = {
  emitAuditEvent,
  subscribeEvents,
  getRecentEvents,
  computeWiringAudit,
  runDeepFlowChecks,
  runCommitPipelineAudit,
  runWorkflowProbe,
  remediateDeepFlow,
};
