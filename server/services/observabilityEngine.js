'use strict';

/**
 * ============================================================
 * AirIsDrop — 8-Pillar Observability, Silent-Failure & Anti-Stress Engine
 * ============================================================
 * Pillars:
 *   1. RED & USE metrics + traceId-correlated log summary
 *   2. Liveness (/health/live) vs Readiness (/health/ready) + dependency map
 *   3. Fallback & Degradation counters + DLQ/retry visibility
 *   4. Synthetic & Canary verification hooks
 *   5. SLO / SLI error-budget burn-rate & symptom-based alerts
 *   6. Data Integrity & Silent-Failure reconciliation audits
 *   7. Edge / Rate-Limit / Auth-burst & Client RUM ingestion
 *   8. Single-pane Incident Readiness & Silent-Failure Matrix + Runbook
 * ============================================================
 */

const os = require('os');
const crypto = require('crypto');
const { execSync } = require('child_process');
const pool = require('../config/mysql');
const stagingAdapter = require('../storage/stagingAdapter');
const geminiKeyPool = require('./geminiKeyPool');
const { getBiometricSummary } = require('./biometricTelemetry');
const { getObservabilityMetrics, getRecentLogs } = require('./logger');
const { defaultWebhookQueue } = require('../utils/webhookRetryQueue');

const _rumBuffer = [];
const _cspBuffer = [];
const _latencies = [];
const _counters = {
  totalRequests: 0,
  total5xx: 0,
  total5xxUnhandled: 0,
  total503FailClosed: 0,
  total429: 0,
  totalAuthFails: 0,
  cacheHits: 0,
  cacheMisses: 0,
  staleServes: 0,
  circuitBreakerOpens: 0,
  rumErrors: 0,
  rumSlowNet: 0,
  cspViolations: 0,
  redisHealthChecks: 0,
  redisHealthFailures: 0,
  lastRedisLatencyMs: null,
  honeypotHits: 0,
  unauthorizedBotStarts: 0,
};

function _stripUriQuery(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'unknown';
  const qIdx = s.indexOf('?');
  return (qIdx >= 0 ? s.slice(0, qIdx) : s).slice(0, 140);
}

function recordCspViolation(payload = {}) {
  const report = payload['csp-report'] || payload.body || payload || {};
  _counters.cspViolations += 1;
  const entry = {
    violatedDirective: String(report['violated-directive'] || report.violatedDirective || report.effectiveDirective || 'unknown').slice(0, 64),
    blockedUri: _stripUriQuery(report['blocked-uri'] || report.blockedURL || report.blockedUri),
    documentUri: _stripUriQuery(report['document-uri'] || report.documentURL || report.documentUri),
    disposition: String(report.disposition || 'enforce').slice(0, 16),
    timestamp: new Date().toISOString(),
  };
  _cspBuffer.push(entry);
  if (_cspBuffer.length > 50) _cspBuffer.shift();
  return entry;
}

function recordRedisHealth(ok, latencyMs = null) {
  _counters.redisHealthChecks += 1;
  if (!ok) _counters.redisHealthFailures += 1;
  if (Number.isFinite(latencyMs) && latencyMs >= 0) {
    _counters.lastRedisLatencyMs = Math.round(latencyMs);
  }
}

function recordUnauthorizedBotStart(chatIdMasked = 'unknown') {
  _counters.unauthorizedBotStarts += 1;
  _rumBuffer.push({
    type: 'unauthorized_bot_start',
    page: '@AirIsDrop_Admin_bot',
    message: `UNAUTHORIZED_START_ATTEMPT from ${String(chatIdMasked).slice(0, 24)}`,
    networkRttMs: null,
    timestamp: new Date().toISOString(),
  });
  if (_rumBuffer.length > 50) _rumBuffer.shift();
}

function recordHoneypotHit(routePath = '/unknown', ip = 'unknown') {
  _counters.honeypotHits += 1;
  _rumBuffer.push({
    type: 'honeypot_hit',
    page: String(routePath || '/unknown').slice(0, 80),
    message: `Canary probe from ${String(ip || 'unknown').slice(0, 32)}`,
    networkRttMs: null,
    timestamp: new Date().toISOString(),
  });
  if (_rumBuffer.length > 50) _rumBuffer.shift();
}

function recordHttpSample(statusCode, latencyMs) {
  _counters.totalRequests += 1;
  if (statusCode >= 500) {
    _counters.total5xx += 1;
    if (statusCode === 503) _counters.total503FailClosed += 1;
    else _counters.total5xxUnhandled += 1;
  }
  if (statusCode === 429) _counters.total429 += 1;
  if (statusCode === 401 || statusCode === 403) _counters.totalAuthFails += 1;
  if (Number.isFinite(latencyMs) && latencyMs >= 0) {
    _latencies.push(latencyMs);
    if (_latencies.length > 500) _latencies.shift();
  }
}

function recordRumEvent(evt = {}) {
  const safe = {
    type: String(evt.type || 'js_error').slice(0, 32),
    page: String(evt.page || 'unknown').slice(0, 80),
    message: String(evt.message || 'client_event').slice(0, 180),
    networkRttMs: Number.isFinite(Number(evt.networkRttMs)) ? Number(evt.networkRttMs) : null,
    timestamp: new Date().toISOString(),
  };
  if (safe.type === 'js_error' || safe.type === 'crash') _counters.rumErrors += 1;
  if (safe.type === 'slow_network' || (safe.networkRttMs !== null && safe.networkRttMs > 2500)) {
    _counters.rumSlowNet += 1;
  }
  _rumBuffer.push(safe);
  if (_rumBuffer.length > 50) _rumBuffer.shift();
  return safe;
}

function _percentile(arr, p) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx]);
}

async function getReadinessReport() {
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

  const stagingStatus = stagingAdapter.getStagingStatus ? stagingAdapter.getStagingStatus() : { backend: stagingAdapter.getBackend(), durable: stagingAdapter.getBackend() !== 'memory', status: 'DEGRADED_MEMORY_FALLBACK' };
  const redisEnabled = process.env.REDIS_ENABLED === 'true';
  const redisConfigured = redisEnabled && Boolean((process.env.REDIS_URL || process.env.REDIS_HOST || '').trim());
  const redisIntentionalSinglePod = process.env.REDIS_ENABLED === 'false' || process.env.SINGLE_POD_INTENTIONAL === 'true';
  const poolSt = geminiKeyPool.getPoolStatus();

  const dependencies = {
    mysql: { status: dbOk ? 'UP' : 'DOWN', latencyMs: dbLatencyMs },
    redis: {
      status: redisConfigured ? 'UP' : (redisIntentionalSinglePod ? 'SINGLE_POD_INTENTIONAL' : (redisEnabled ? 'REDIS_CONFIG_MISSING' : 'DEGRADED_MEMORY_FALLBACK')),
      enabled: redisEnabled,
      intentionalSinglePod: !redisConfigured && redisIntentionalSinglePod,
      latencyMs: _counters.lastRedisLatencyMs,
      healthChecks: _counters.redisHealthChecks,
      healthFailures: _counters.redisHealthFailures,
    },
    signaling: { status: redisConfigured ? 'MULTI_POD_REDIS' : (redisIntentionalSinglePod ? 'SINGLE_POD_INTENTIONAL' : 'SINGLE_POD_MAP') },
    staging: {
      status: stagingStatus.durable ? stagingStatus.status : 'STAGING_DEGRADED',
      backend: stagingStatus.backend,
      durable: stagingStatus.durable,
      fallbackOps: stagingStatus.fallbackOps || { puts: 0, gets: 0, lastFallbackAt: null },
    },
    auth: { status: Boolean((process.env.JWT_SECRET || '').trim()) ? 'CONFIGURED' : 'UNCONFIGURED' },
    geminiPool: {
      status: poolSt.activeCount > 0 ? 'ACTIVE' : (poolSt.configuredSlots > 0 ? 'COOLDOWN_24H' : 'UNCONFIGURED'),
      active: poolSt.activeCount,
      total: poolSt.configuredSlots,
      vaultStatus: poolSt.vaultStatus,
      vaultKeyConfigured: poolSt.vaultKeyConfigured,
      storageMode: poolSt.storageMode,
    },
  };

  let gitSha = String(process.env.RENDER_GIT_COMMIT || process.env.GIT_SHA || '').trim().slice(0, 8);
  if (!gitSha) {
    try {
      gitSha = execSync('git rev-parse --short HEAD', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch (_) {
      gitSha = 'unknown';
    }
  }
  const buildId = process.env.BUILD_ID || `20261228-${gitSha}`;

  return {
    live: true,
    ready: dbOk,
    gitSha,
    buildId,
    dependencies,
  };
}

async function runReconciliationAudit() {
  let stagedCount = 0;
  let completedCount = 0;
  let auditLogCount = 0;
  let orphanedCompletedCount = 0;
  let dbReachable = false;

  try {
    const [sRows] = await pool.execute(`SELECT COUNT(*) AS cnt FROM encrypted_sessions WHERE status IN ('STAGED', 'GRABBED')`);
    const [cRows] = await pool.execute(`SELECT COUNT(*) AS cnt FROM encrypted_sessions WHERE status IN ('TRANSFERRED', 'DOWNLOAD_FETCHED')`);
    const [aRows] = await pool.execute(`SELECT COUNT(*) AS cnt FROM transfer_audit_history`);
    stagedCount = Number(sRows?.[0]?.cnt || 0);
    completedCount = Number(cRows?.[0]?.cnt || 0);
    auditLogCount = Number(aRows?.[0]?.cnt || 0);
    try {
      const [oRows] = await pool.execute(
        `SELECT COUNT(*) AS cnt
         FROM encrypted_sessions es
         LEFT JOIN transfer_audit_history tah ON tah.session_id = es.session_id
         WHERE es.status IN ('TRANSFERRED', 'DOWNLOAD_FETCHED') AND tah.session_id IS NULL`
      );
      orphanedCompletedCount = Number(oRows?.[0]?.cnt || 0);
    } catch (_) {
      orphanedCompletedCount = completedCount > 0 && auditLogCount === 0 ? completedCount : 0;
    }
    dbReachable = true;
  } catch (_) {
    dbReachable = false;
  }

  const poolSt = geminiKeyPool.getPoolStatus();
  const poolDrift = poolSt.slots.filter((s) => s.configured && s.state !== 'ACTIVE' && s.state !== 'COOLDOWN_24H').length;
  const countGap = dbReachable && (orphanedCompletedCount > 0 || (completedCount > 0 && auditLogCount === 0));

  return {
    generatedAt: new Date().toISOString(),
    dbReachable,
    stagedOrGrabbed: stagedCount,
    completedTransfers: completedCount,
    auditHistoryRows: auditLogCount,
    completedTransfersWithoutAudit: orphanedCompletedCount,
    geminiPoolDriftCount: poolDrift,
    reconciliationDriftDetected: countGap || poolDrift > 0,
    note: !dbReachable
      ? 'DB unreachable — reconciliation deferred'
      : (countGap
          ? `${orphanedCompletedCount || completedCount} completed transfer(s) missing transfer_audit_history rows`
          : 'Reconciliation balanced'),
  };
}

/**
 * Safely backfill orphaned TRANSFERRED/DOWNLOAD_FETCHED sessions into transfer_audit_history.
 * Supports dryRun=true for non-destructive preview.
 */
async function reconcileOrphanedTransfers({ dryRun = true } = {}) {
  try {
    const [orphans] = await pool.execute(
      `SELECT es.session_id, es.sender_id, es.receiver_id, es.file_name, es.file_size_bytes,
              es.status, COALESCE(es.transferred_at, es.updated_at, es.created_at) AS completed_at
       FROM encrypted_sessions es
       LEFT JOIN transfer_audit_history tah ON tah.session_id = es.session_id
       WHERE es.status IN ('TRANSFERRED', 'DOWNLOAD_FETCHED') AND tah.session_id IS NULL
       ORDER BY es.updated_at DESC
       LIMIT 200`
    );
    const count = Array.isArray(orphans) ? orphans.length : 0;
    if (dryRun || count === 0) {
      return { dryRun: Boolean(dryRun), dbReachable: true, orphanedCount: count, backfilledCount: 0 };
    }
    let backfilledCount = 0;
    for (const row of orphans) {
      const [res] = await pool.execute(
        `INSERT IGNORE INTO transfer_audit_history
           (session_id, sender_id, receiver_id, last_transfer_at, last_file_name, file_size_bytes, transfer_status, transferred_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.session_id,
          row.sender_id ? String(row.sender_id) : null,
          row.receiver_id ? String(row.receiver_id) : null,
          row.completed_at || new Date(),
          row.file_name || null,
          row.file_size_bytes !== null && row.file_size_bytes !== undefined ? Number(row.file_size_bytes) : null,
          row.status || 'TRANSFERRED',
          row.completed_at || new Date(),
        ]
      );
      backfilledCount += Number(res?.affectedRows || 0);
    }
    return { dryRun: false, dbReachable: true, orphanedCount: count, backfilledCount };
  } catch (e) {
    return { dryRun: Boolean(dryRun), dbReachable: false, orphanedCount: 0, backfilledCount: 0, error: e.message };
  }
}

async function buildEightPillarReport(options = {}) {
  const correlationKey = String(
    options.correlationKey || options.traceId || `obs-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`
  ).slice(0, 64);
  const readiness = await getReadinessReport();
  const reconciliation = await runReconciliationAudit();
  const loggerMetrics = getObservabilityMetrics();
  const bio = getBiometricSummary();
  const dlqStats = defaultWebhookQueue.getStats();
  const mem = process.memoryUsage();
  const uptimeSec = Math.max(1, Math.round(process.uptime()));

  const totalReq = Math.max(_counters.totalRequests, loggerMetrics.totalRequests || 0);
  const count5xx = Math.max(_counters.total5xx, loggerMetrics.status5xx || 0);
  const count5xxUnhandled = Math.max(_counters.total5xxUnhandled, loggerMetrics.status5xxUnhandled || 0);
  const count503FailClosed = Math.max(_counters.total503FailClosed, loggerMetrics.status503FailClosed || 0);
  const errorRatePct = totalReq > 0 ? Number(((count5xxUnhandled / totalReq) * 100).toFixed(2)) : 0;
  const failClosed503RatePct = totalReq > 0 ? Number(((count503FailClosed / totalReq) * 100).toFixed(2)) : 0;
  const rps = Number((totalReq / uptimeSec).toFixed(3));
  const p95Ms = _percentile(_latencies, 95);
  const p99Ms = _percentile(_latencies, 99);

  const stagingDegraded = !readiness.dependencies.staging.durable;
  const redisDegraded = readiness.dependencies.redis.status !== 'UP';
  const dlqJump = (dlqStats.dlq || 0) > 0;
  const rumUp = _counters.rumErrors > 0;

  const silentFailures = [
    {
      pattern: 'Sudden latency drop + stale/fallback serve',
      triggered: _counters.staleServes > 0 || stagingDegraded || redisDegraded,
      severity: stagingDegraded || redisDegraded ? 'WARN' : 'OK',
      detail: `staleServes=${_counters.staleServes}, staging=${readiness.dependencies.staging.status}, redis=${readiness.dependencies.redis.status}`,
    },
    {
      pattern: 'DLQ jump / silent message drop',
      triggered: dlqJump,
      severity: dlqJump ? 'CRITICAL' : 'OK',
      detail: `pending=${dlqStats.pending || 0}, dlq=${dlqStats.dlq || 0}`,
    },
    {
      pattern: 'HTTP 200 + DB/audit count gap (reconciliation drift)',
      triggered: reconciliation.reconciliationDriftDetected,
      severity: reconciliation.reconciliationDriftDetected ? 'CRITICAL' : 'OK',
      detail: reconciliation.note,
    },
    {
      pattern: 'Backend green + Client RUM crash/errors up',
      triggered: readiness.ready && rumUp,
      severity: rumUp ? 'WARN' : 'OK',
      detail: `rumErrors=${_counters.rumErrors}, rumSlowNet=${_counters.rumSlowNet}`,
    },
    {
      pattern: 'Honeypot / Canary route probes detected',
      triggered: _counters.honeypotHits > 0,
      severity: _counters.honeypotHits > 0 ? 'CRITICAL' : 'OK',
      detail: `honeypotHits=${_counters.honeypotHits}`,
    },
    {
      pattern: 'Unauthorized Telegram /start attempts',
      triggered: _counters.unauthorizedBotStarts > 0,
      severity: _counters.unauthorizedBotStarts > 0 ? 'WARN' : 'OK',
      detail: `unauthorizedBotStarts=${_counters.unauthorizedBotStarts}`,
    },
    {
      pattern: 'CSP violation spike / policy drift',
      triggered: _counters.cspViolations > 0,
      severity: _counters.cspViolations > 0 ? 'WARN' : 'OK',
      detail: `cspViolations=${_counters.cspViolations}`,
    },
  ];

  const sloAlerts = [];
  if (errorRatePct > 1) {
    sloAlerts.push({ severity: 'CRITICAL', code: 'SLO_5XX_BURN_RATE', detail: `Unhandled 5xx rate ${errorRatePct}% > 1.0% threshold` });
  }
  if (count503FailClosed > 0) {
    sloAlerts.push({
      severity: 'WARN',
      code: 'FAIL_CLOSED_503_ACTIVE',
      detail: `${count503FailClosed} intentional fail-closed 503 response(s) (excluded from unhandled 5xx burn rate)`,
    });
  }
  if (dlqJump) {
    sloAlerts.push({ severity: 'CRITICAL', code: 'WEBHOOK_DLQ_GROWTH', detail: `${dlqStats.dlq} event(s) in DLQ` });
  }
  if ((loggerMetrics.status401 || 0) + (loggerMetrics.status403 || 0) > 25) {
    sloAlerts.push({ severity: 'WARN', code: 'AUTH_FAILURE_BURST', detail: `401/403 count=${(loggerMetrics.status401 || 0) + (loggerMetrics.status403 || 0)}` });
  }
  if (process.env.REQUIRE_BIOMETRIC_LIVENESS !== 'true') {
    sloAlerts.push({
      severity: 'WARN',
      code: 'BIOMETRIC_LIVENESS_OPTIONAL',
      detail: 'REQUIRE_BIOMETRIC_LIVENESS is not true; single-frame uploads are quarantined pending live liveness.',
    });
  }

  const hasCriticalHop = !readiness.ready || reconciliation.reconciliationDriftDetected || count5xxUnhandled > 0 || dlqJump;
  const hasDegradedHop = stagingDegraded || redisDegraded || rumUp || count503FailClosed > 0 || _counters.cspViolations > 0 || _counters.unauthorizedBotStarts > 0;
  const overallStatus = hasCriticalHop ? 'CRITICAL' : hasDegradedHop ? 'DEGRADED' : 'HEALTHY';

  const pipelineTrace = {
    correlationKey,
    overallStatus,
    hops: [
      { hop: 'edge_rum', status: rumUp ? 'DEGRADED' : 'HEALTHY', rumErrors: _counters.rumErrors, cspViolations: _counters.cspViolations },
      { hop: 'render_red_use', status: count5xxUnhandled > 0 ? 'CRITICAL' : count503FailClosed > 0 || stagingDegraded || redisDegraded ? 'DEGRADED' : 'HEALTHY', unhandled5xx: count5xxUnhandled, failClosed503: count503FailClosed, errorRatePct },
      { hop: 'reconciliation_audit', status: reconciliation.reconciliationDriftDetected ? 'CRITICAL' : reconciliation.dbReachable ? 'HEALTHY' : 'DEGRADED', driftCount: reconciliation.orphanedTransfers?.length || 0 },
      { hop: 'slo_playbook', status: sloAlerts.some((a) => a.severity === 'CRITICAL') ? 'CRITICAL' : sloAlerts.length > 0 ? 'DEGRADED' : 'HEALTHY', alertCount: sloAlerts.length },
    ],
  };

  return {
    generatedAt: new Date().toISOString(),
    correlationKey,
    overallStatus,
    pipelineTrace,
    pillar1_redUse: {
      correlationKey,
      rps,
      totalRequests: totalReq,
      total5xxCount: count5xx,
      unhandled5xxCount: count5xxUnhandled,
      failClosed503Count: count503FailClosed,
      errorRatePct,
      failClosed503RatePct,
      last5xx: loggerMetrics.last5xx || null,
      p95LatencyMs: p95Ms,
      p99LatencyMs: p99Ms,
      rssMb: Math.round(mem.rss / (1024 * 1024)),
      heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024)),
      loadAvg1m: Number((os.loadavg?.()[0] || 0).toFixed(2)),
      recentTraceLogs: getRecentLogs(10).map((l) => ({ timestamp: l.timestamp, level: l.level, message: l.message, requestId: l.requestId })),
    },
    pillar2_health: { ...readiness, correlationKey },
    pillar3_fallbacks: {
      cacheHits: _counters.cacheHits,
      cacheMisses: _counters.cacheMisses,
      staleServes: _counters.staleServes,
      circuitBreakerOpens: _counters.circuitBreakerOpens,
      stagingDegraded,
      storageFallbackCount: (readiness.dependencies.staging.fallbackOps?.puts || 0) + (readiness.dependencies.staging.fallbackOps?.gets || 0),
      storageFallbackOps: readiness.dependencies.staging.fallbackOps || { puts: 0, gets: 0, lastFallbackAt: null },
      stagingMetrics: typeof stagingAdapter.getStagingMetrics === 'function' ? stagingAdapter.getStagingMetrics() : { bucketLatencyP95Ms: 0, signedUrlFailures: 0, missingObject404Count: 0, orphanDeleteFailures: 0 },
      redisDegraded,
      redisHealth: {
        checks: _counters.redisHealthChecks,
        failures: _counters.redisHealthFailures,
        lastLatencyMs: _counters.lastRedisLatencyMs,
      },
      webhookQueue: dlqStats,
      geminiPool: readiness.dependencies.geminiPool,
    },
    pillar4_canary: {
      biometricLockouts: bio.lockoutTriggered || 0,
      spoofBlocked: bio.spoofBlocked || 0,
      replayBlocked: bio.replayBlocked || 0,
    },
    pillar5_sloAlerts: {
      correlationKey,
      targetAvailabilityPct: 99.9,
      currentErrorRatePct: errorRatePct,
      failClosed503RatePct,
      overallStatus,
      alerts: sloAlerts,
    },
    pillar6_reconciliation: { ...reconciliation, correlationKey },
    pillar7_edgeRum: {
      correlationKey,
      status429Count: Math.max(_counters.total429, loggerMetrics.status429 || 0),
      authFailureCount: (loggerMetrics.status401 || 0) + (loggerMetrics.status403 || 0),
      rumErrors: _counters.rumErrors,
      rumSlowNet: _counters.rumSlowNet,
      cspViolations: _counters.cspViolations,
      recentCspViolations: _cspBuffer.slice(-10),
      honeypotHits: _counters.honeypotHits,
      unauthorizedBotStarts: _counters.unauthorizedBotStarts,
      recentRum: _rumBuffer.slice(-10),
    },
    pillar8_incidentPlaybook: {
      correlationKey,
      overallStatus,
      rollbackThreshold: 'Rollback deploy if unhandled 5xx > 1% for 5m OR readiness=false OR reconciliation drift persists.',
      silentFailures,
    },
  };
}

function _resetForTests() {
  _rumBuffer.length = 0;
  _cspBuffer.length = 0;
  _latencies.length = 0;
  Object.keys(_counters).forEach((k) => { _counters[k] = k === 'lastRedisLatencyMs' ? null : 0; });
}

module.exports = {
  recordHttpSample,
  recordRumEvent,
  recordCspViolation,
  recordRedisHealth,
  recordHoneypotHit,
  recordUnauthorizedBotStart,
  getReadinessReport,
  runReconciliationAudit,
  reconcileOrphanedTransfers,
  buildEightPillarReport,
  _resetForTests,
};
