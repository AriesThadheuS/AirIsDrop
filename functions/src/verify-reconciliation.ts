/**
 * ============================================================================
 * AirIsDrop — Reconciliation Cloud Function E2E Verification Script
 * ============================================================================
 * Seeds 3 deterministic test scenarios, waits for function execution, verifies
 * Firestore state mutations, and optionally tears down all test artifacts.
 *
 * USAGE:
 *   # Install dependencies
 *   npm install firebase-admin axios chalk
 *
 *   # Run verification (waits for function, then asserts)
 *   ts-node src/verify-reconciliation.ts
 *
 *   # Run verification + cleanup all test artifacts when done
 *   ts-node src/verify-reconciliation.ts --cleanup
 *
 *   # Point at local Firebase Emulator instead of production
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 ts-node src/verify-reconciliation.ts
 *
 * TRIGGER CLOUD FUNCTION MANUALLY:
 *   # Firebase Emulator (starts all emulators):
 *   firebase emulators:start --only functions,firestore
 *
 *   # Invoke locally via emulator HTTP trigger:
 *   curl -X POST http://127.0.0.1:5001/<project-id>/us-central1/reconcileBackendSyncWorker
 *
 *   # Invoke deployed v2 function via gcloud:
 *   gcloud functions call reconcileBackendSyncWorker --region=us-central1
 *
 *   # Invoke via Pub/Sub message (v2 schedule trigger):
 *   gcloud pubsub topics publish firebase-schedule-reconcileBackendSyncWorker \
 *     --message="{}"
 * ============================================================================
 */

import * as admin from 'firebase-admin';
import * as path from 'path';
import * as fs from 'fs';

// ============================================================================
// TYPES — mirrored from reconcileWorker.ts for assertion clarity
// ============================================================================

type SyncStatus = 'pending' | 'failed_retryable' | 'synced' | 'moved_to_dlq';

interface AxiosSyncPayload {
  uid: string;
  email: string;
  name: string;
  displayName?: string;
  authProvider?: string;
  action: 'CREATE' | 'UPDATE' | 'DELETE';
  metadata?: Record<string, unknown>;
}

interface PendingSyncSeedDocument {
  status: SyncStatus;
  retryCount: number;
  payload: AxiosSyncPayload;
  queuedAt: admin.firestore.FieldValue;
  synced: boolean;
  testScenario: string;
}

interface AssertionResult {
  docId: string;
  scenario: string;
  passed: boolean;
  detail: string;
}

interface SuiteReport {
  passed: number;
  failed: number;
  total: number;
  duration: string;
  results: AssertionResult[];
}

// ============================================================================
// CONFIGURATION
// ============================================================================

const VERIFY_CONFIG = {
  /** Collection to seed and poll */
  PENDING_COLLECTION: 'pending_backend_sync',
  DLQ_COLLECTION: 'dlq_backend_sync',

  /** How long to wait per poll cycle */
  POLL_INTERVAL_MS: 5_000,
  /** Maximum total wait time before timing out */
  POLL_TIMEOUT_MS: 60_000,

  /** Service account key path (override via env var) */
  SERVICE_ACCOUNT_PATH: process.env.GOOGLE_APPLICATION_CREDENTIALS
    || path.resolve(__dirname, '../../serviceAccountKey.json'),

  /** Deterministic test document IDs — prefixed for easy bulk teardown */
  DOC_HAPPY_PATH_ID: 'test__doc_happy_path',
  DOC_RETRY_FAIL_ID: 'test__doc_retry_fail',
  DOC_DLQ_ID: 'test__doc_dlq_escalation',

  DLQ_DOC_PREFIX: 'dlq_',
};

// ============================================================================
// FIREBASE INITIALIZATION
// ============================================================================

function initFirebase(): admin.firestore.Firestore {
  if (admin.apps.length) return admin.firestore();

  if (fs.existsSync(VERIFY_CONFIG.SERVICE_ACCOUNT_PATH)) {
    const serviceAccount = JSON.parse(
      fs.readFileSync(VERIFY_CONFIG.SERVICE_ACCOUNT_PATH, 'utf8')
    );
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
    });
    print('info', `Initialized Firebase Admin with service account key.`);
  } else if (process.env.FIRESTORE_EMULATOR_HOST) {
    // Emulator mode — no key required
    admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'airdrop-e819e' });
    print('info', `Initialized Firebase Admin in Emulator mode: ${process.env.FIRESTORE_EMULATOR_HOST}`);
  } else {
    // ADC (Application Default Credentials) — works in Cloud Build / GCP environments
    admin.initializeApp();
    print('info', `Initialized Firebase Admin using Application Default Credentials (ADC).`);
  }

  return admin.firestore();
}

// ============================================================================
// CONSOLE HELPERS (coloured + structured output)
// ============================================================================

const CLR = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  dim: '\x1b[2m',
};

function print(level: 'info' | 'success' | 'warn' | 'error' | 'step' | 'dim', msg: string): void {
  const ts = new Date().toISOString().substring(11, 23);
  const icons: Record<string, string> = {
    info:    `${CLR.cyan}ℹ${CLR.reset}`,
    success: `${CLR.green}✔${CLR.reset}`,
    warn:    `${CLR.yellow}⚠${CLR.reset}`,
    error:   `${CLR.red}✖${CLR.reset}`,
    step:    `${CLR.bold}→${CLR.reset}`,
    dim:     `${CLR.dim}·${CLR.reset}`,
  };
  console.log(`${CLR.dim}[${ts}]${CLR.reset} ${icons[level]} ${msg}`);
}

function printBanner(title: string): void {
  console.log('');
  console.log(`${CLR.bold}${'═'.repeat(66)}${CLR.reset}`);
  console.log(`${CLR.bold}  ${title}${CLR.reset}`);
  console.log(`${CLR.bold}${'═'.repeat(66)}${CLR.reset}`);
}

function printSeparator(): void {
  console.log(`${CLR.dim}${'─'.repeat(66)}${CLR.reset}`);
}

// ============================================================================
// PHASE 1 — SEED
// Seeds 3 deterministic test records into `pending_backend_sync`.
// ============================================================================

async function seedTestDocuments(db: admin.firestore.Firestore): Promise<void> {
  printBanner('PHASE 1 — SEEDING TEST DOCUMENTS');

  const now = admin.firestore.FieldValue.serverTimestamp();

  // ── Scenario 1: Happy Path ────────────────────────────────────────────────
  const happyPathDoc: PendingSyncSeedDocument = {
    status: 'pending',
    retryCount: 0,
    synced: false,
    testScenario: 'happy_path',
    queuedAt: now,
    payload: {
      uid: 'test_uid_happy_path_001',
      email: 'alice@airisdrop.test',
      name: 'Alice Testuser',
      displayName: 'Alice Testuser',
      authProvider: 'email',
      action: 'CREATE',
      metadata: { scenario: 'happy_path', seededAt: new Date().toISOString() },
    },
  };

  // ── Scenario 2: Retryable Failure ─────────────────────────────────────────
  // retryCount = 2 → on next run it will become 3 with backoff applied
  const retryFailDoc: PendingSyncSeedDocument = {
    status: 'pending',
    retryCount: 2,
    synced: false,
    testScenario: 'retry_fail',
    queuedAt: now,
    payload: {
      uid: 'test_uid_retry_fail_002',
      email: 'bob@airisdrop.test',
      name: 'Bob Retryuser',
      displayName: 'Bob Retryuser',
      authProvider: 'email',
      action: 'CREATE',
      // trigger_503: true signals mock server to respond with 503
      metadata: { scenario: 'retry_fail', trigger_503: true, seededAt: new Date().toISOString() },
    },
  };

  // ── Scenario 3: DLQ Escalation ────────────────────────────────────────────
  // retryCount = 4 → next failure brings it to 5 = MAX_RETRIES → DLQ
  const dlqDoc: PendingSyncSeedDocument = {
    status: 'failed_retryable',
    retryCount: 4,
    synced: false,
    testScenario: 'dlq_escalation',
    queuedAt: now,
    payload: {
      uid: 'test_uid_dlq_escalate_003',
      email: 'charlie@airisdrop.test',
      name: 'Charlie Dlquser',
      displayName: 'Charlie Dlquser',
      authProvider: 'email',
      action: 'CREATE',
      // trigger_permanent_fail: true signals mock to return 500 always
      metadata: { scenario: 'dlq_escalation', trigger_permanent_fail: true, seededAt: new Date().toISOString() },
    },
  };

  const batch = db.batch();
  batch.set(db.collection(VERIFY_CONFIG.PENDING_COLLECTION).doc(VERIFY_CONFIG.DOC_HAPPY_PATH_ID), happyPathDoc);
  batch.set(db.collection(VERIFY_CONFIG.PENDING_COLLECTION).doc(VERIFY_CONFIG.DOC_RETRY_FAIL_ID), retryFailDoc);
  batch.set(db.collection(VERIFY_CONFIG.PENDING_COLLECTION).doc(VERIFY_CONFIG.DOC_DLQ_ID), dlqDoc);
  await batch.commit();

  print('success', `Seeded 3 test documents into: ${VERIFY_CONFIG.PENDING_COLLECTION}`);
  print('dim', `  → ${VERIFY_CONFIG.DOC_HAPPY_PATH_ID}  (status: pending, retryCount: 0)`);
  print('dim', `  → ${VERIFY_CONFIG.DOC_RETRY_FAIL_ID}    (status: pending, retryCount: 2)`);
  print('dim', `  → ${VERIFY_CONFIG.DOC_DLQ_ID}  (status: failed_retryable, retryCount: 4)`);
}

// ============================================================================
// PHASE 2 — WAIT / POLL
// Polls Firestore every 5s until all 3 records have been mutated (or 60s)
// ============================================================================

async function waitForFunctionCompletion(db: admin.firestore.Firestore): Promise<boolean> {
  printBanner('PHASE 2 — POLLING FOR FUNCTION EXECUTION');
  print('info', `Polling every ${VERIFY_CONFIG.POLL_INTERVAL_MS / 1000}s, timeout ${VERIFY_CONFIG.POLL_TIMEOUT_MS / 1000}s`);
  print('warn', `Trigger the Cloud Function manually now if running outside auto-schedule!`);
  printSeparator();

  const startMs = Date.now();
  let poll = 0;

  const terminalStatuses = new Set<SyncStatus>(['synced', 'moved_to_dlq', 'failed_retryable']);
  const docIds = [
    VERIFY_CONFIG.DOC_HAPPY_PATH_ID,
    VERIFY_CONFIG.DOC_RETRY_FAIL_ID,
    VERIFY_CONFIG.DOC_DLQ_ID,
  ];

  while (Date.now() - startMs < VERIFY_CONFIG.POLL_TIMEOUT_MS) {
    poll++;
    await sleep(VERIFY_CONFIG.POLL_INTERVAL_MS);

    const elapsed = ((Date.now() - startMs) / 1000).toFixed(0);
    print('dim', `  Poll #${poll} | elapsed: ${elapsed}s`);

    const docs = await Promise.all(
      docIds.map((id) => db.collection(VERIFY_CONFIG.PENDING_COLLECTION).doc(id).get())
    );

    const statuses = docs.map((d) => (d.exists ? (d.data()?.status as SyncStatus | undefined) : undefined));
    const allTerminal = statuses.every((s) => s && terminalStatuses.has(s));

    statuses.forEach((s, i) => {
      const colour = s === 'synced' ? CLR.green : s === 'moved_to_dlq' ? CLR.red : CLR.yellow;
      print('dim', `    ${docIds[i]}: ${colour}${s ?? 'unmodified'}${CLR.reset}`);
    });

    if (allTerminal) {
      print('success', `All 3 records reached a terminal state after ${elapsed}s.`);
      return true;
    }
  }

  print('error', `Polling timed out after ${VERIFY_CONFIG.POLL_TIMEOUT_MS / 1000}s. Not all records reached terminal state.`);
  return false;
}

// ============================================================================
// PHASE 3 — ASSERT
// Reads final Firestore state and runs structural assertions per scenario.
// ============================================================================

async function runAssertions(db: admin.firestore.Firestore): Promise<SuiteReport> {
  printBanner('PHASE 3 — RUNNING ASSERTIONS');
  const startMs = Date.now();
  const results: AssertionResult[] = [];

  // ── Helper: push assertion result ──────────────────────────────────────────
  function assert(docId: string, scenario: string, condition: boolean, detail: string): void {
    const r: AssertionResult = { docId, scenario, passed: condition, detail };
    results.push(r);
    if (condition) {
      print('success', `  [PASS] ${scenario}: ${detail}`);
    } else {
      print('error', `  [FAIL] ${scenario}: ${detail}`);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 3A. Happy Path — expect status = "synced" + syncedAt field present
  // ─────────────────────────────────────────────────────────────────────────
  printSeparator();
  print('step', `Asserting: doc_happy_path (Scenario 1 — Success Path)`);
  const happyDoc = await db.collection(VERIFY_CONFIG.PENDING_COLLECTION).doc(VERIFY_CONFIG.DOC_HAPPY_PATH_ID).get();
  const happyData = happyDoc.data();

  assert(VERIFY_CONFIG.DOC_HAPPY_PATH_ID, 'Happy Path — document exists', happyDoc.exists,
    `Document ${VERIFY_CONFIG.DOC_HAPPY_PATH_ID} present in Firestore`);
  assert(VERIFY_CONFIG.DOC_HAPPY_PATH_ID, 'Happy Path — status == "synced"', happyData?.status === 'synced',
    `status = "${happyData?.status}" (expected "synced")`);
  assert(VERIFY_CONFIG.DOC_HAPPY_PATH_ID, 'Happy Path — syncedAt is set', happyData?.syncedAt != null,
    `syncedAt = ${JSON.stringify(happyData?.syncedAt ?? 'null')}`);
  assert(VERIFY_CONFIG.DOC_HAPPY_PATH_ID, 'Happy Path — lastError removed', happyData?.lastError == null,
    `lastError field should be deleted on success`);

  // ─────────────────────────────────────────────────────────────────────────
  // 3B. Retry Fail Path — expect status = "failed_retryable", retryCount = 3,
  //      nextRetryAt is a future Timestamp
  // ─────────────────────────────────────────────────────────────────────────
  printSeparator();
  print('step', `Asserting: doc_retry_fail (Scenario 2 — Retryable Failure)`);
  const retryDoc = await db.collection(VERIFY_CONFIG.PENDING_COLLECTION).doc(VERIFY_CONFIG.DOC_RETRY_FAIL_ID).get();
  const retryData = retryDoc.data();
  const nowMs = Date.now();
  const nextRetryTs: admin.firestore.Timestamp | undefined = retryData?.nextRetryAt;

  assert(VERIFY_CONFIG.DOC_RETRY_FAIL_ID, 'Retry Fail — document exists', retryDoc.exists,
    `Document ${VERIFY_CONFIG.DOC_RETRY_FAIL_ID} present in Firestore`);
  assert(VERIFY_CONFIG.DOC_RETRY_FAIL_ID, 'Retry Fail — status == "failed_retryable"', retryData?.status === 'failed_retryable',
    `status = "${retryData?.status}" (expected "failed_retryable")`);
  assert(VERIFY_CONFIG.DOC_RETRY_FAIL_ID, 'Retry Fail — retryCount incremented to 3', retryData?.retryCount === 3,
    `retryCount = ${retryData?.retryCount} (expected 3)`);
  assert(VERIFY_CONFIG.DOC_RETRY_FAIL_ID, 'Retry Fail — nextRetryAt is set', nextRetryTs != null,
    `nextRetryAt = ${nextRetryTs ? nextRetryTs.toDate().toISOString() : 'null'}`);
  assert(VERIFY_CONFIG.DOC_RETRY_FAIL_ID, 'Retry Fail — nextRetryAt is in the future (backoff applied)',
    nextRetryTs != null && nextRetryTs.toMillis() > nowMs,
    `nextRetryAt ${nextRetryTs?.toDate().toISOString()} > now ${new Date(nowMs).toISOString()}`);
  assert(VERIFY_CONFIG.DOC_RETRY_FAIL_ID, 'Retry Fail — lastError.message present', !!retryData?.lastError?.message,
    `lastError.message = "${retryData?.lastError?.message ?? 'null'}"`);

  // ─────────────────────────────────────────────────────────────────────────
  // 3C. DLQ Escalation — original status = "moved_to_dlq", new dlq doc exists
  //      with full error trace and correct payload
  // ─────────────────────────────────────────────────────────────────────────
  printSeparator();
  print('step', `Asserting: doc_dlq_escalation (Scenario 3 — DLQ Escalation)`);
  const originalDlqSourceDoc = await db.collection(VERIFY_CONFIG.PENDING_COLLECTION).doc(VERIFY_CONFIG.DOC_DLQ_ID).get();
  const originalDlqData = originalDlqSourceDoc.data();

  assert(VERIFY_CONFIG.DOC_DLQ_ID, 'DLQ — original document exists', originalDlqSourceDoc.exists,
    `Document ${VERIFY_CONFIG.DOC_DLQ_ID} still exists in pending_backend_sync`);
  assert(VERIFY_CONFIG.DOC_DLQ_ID, 'DLQ — original status == "moved_to_dlq"', originalDlqData?.status === 'moved_to_dlq',
    `status = "${originalDlqData?.status}" (expected "moved_to_dlq")`);
  assert(VERIFY_CONFIG.DOC_DLQ_ID, 'DLQ — retryCount == 5', originalDlqData?.retryCount === 5,
    `retryCount = ${originalDlqData?.retryCount} (expected 5)`);

  // DLQ collection assertions
  const dlqDocId = `${VERIFY_CONFIG.DLQ_DOC_PREFIX}${VERIFY_CONFIG.DOC_DLQ_ID}`;
  const dlqDoc = await db.collection(VERIFY_CONFIG.DLQ_COLLECTION).doc(dlqDocId).get();
  const dlqData = dlqDoc.data();

  assert(dlqDocId, 'DLQ — escalated doc exists in dlq_backend_sync', dlqDoc.exists,
    `Document "${dlqDocId}" present in ${VERIFY_CONFIG.DLQ_COLLECTION}`);
  assert(dlqDocId, 'DLQ — status == "escalated_to_dlq"', dlqData?.status === 'escalated_to_dlq',
    `status = "${dlqData?.status}" (expected "escalated_to_dlq")`);
  assert(dlqDocId, 'DLQ — originalDocId matches source', dlqData?.originalDocId === VERIFY_CONFIG.DOC_DLQ_ID,
    `originalDocId = "${dlqData?.originalDocId}" (expected "${VERIFY_CONFIG.DOC_DLQ_ID}")`);
  assert(dlqDocId, 'DLQ — payload.uid matches seeded value', dlqData?.payload?.uid === 'test_uid_dlq_escalate_003',
    `payload.uid = "${dlqData?.payload?.uid}"`);
  assert(dlqDocId, 'DLQ — finalError.message present', !!dlqData?.finalError?.message,
    `finalError.message = "${dlqData?.finalError?.message ?? 'null'}"`);
  assert(dlqDocId, 'DLQ — escalatedAt timestamp present', dlqData?.escalatedAt != null,
    `escalatedAt = ${dlqData?.escalatedAt ? JSON.stringify(dlqData.escalatedAt) : 'null'}`);

  // ─────────────────────────────────────────────────────────────────────────
  // 3D. DLQ Collection Cardinality — exactly 1 test record in dlq_backend_sync
  // ─────────────────────────────────────────────────────────────────────────
  printSeparator();
  print('step', `Asserting: DLQ collection cardinality`);
  const dlqSnapshot = await db
    .collection(VERIFY_CONFIG.DLQ_COLLECTION)
    .where('originalDocId', '==', VERIFY_CONFIG.DOC_DLQ_ID)
    .get();

  assert('dlq_backend_sync', 'DLQ Cardinality — exactly 1 DLQ record for dlq_escalation scenario',
    dlqSnapshot.docs.length === 1,
    `Found ${dlqSnapshot.docs.length} DLQ document(s) (expected exactly 1)`);

  // ─────────────────────────────────────────────────────────────────────────
  // SUMMARY
  // ─────────────────────────────────────────────────────────────────────────
  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  const duration = `${((Date.now() - startMs) / 1000).toFixed(2)}s`;

  return { passed, failed, total: results.length, duration, results };
}

// ============================================================================
// PHASE 4 — TEARDOWN
// Deletes all seeded records from `pending_backend_sync` and `dlq_backend_sync`
// Only runs when `--cleanup` flag is passed.
// ============================================================================

async function teardown(db: admin.firestore.Firestore): Promise<void> {
  printBanner('PHASE 4 — TEARDOWN & CLEANUP');

  const docsToDelete: { collection: string; docId: string }[] = [
    { collection: VERIFY_CONFIG.PENDING_COLLECTION, docId: VERIFY_CONFIG.DOC_HAPPY_PATH_ID },
    { collection: VERIFY_CONFIG.PENDING_COLLECTION, docId: VERIFY_CONFIG.DOC_RETRY_FAIL_ID },
    { collection: VERIFY_CONFIG.PENDING_COLLECTION, docId: VERIFY_CONFIG.DOC_DLQ_ID },
    {
      collection: VERIFY_CONFIG.DLQ_COLLECTION,
      docId: `${VERIFY_CONFIG.DLQ_DOC_PREFIX}${VERIFY_CONFIG.DOC_DLQ_ID}`,
    },
  ];

  const batch = db.batch();
  for (const { collection, docId } of docsToDelete) {
    batch.delete(db.collection(collection).doc(docId));
  }
  await batch.commit();

  docsToDelete.forEach(({ collection, docId }) => {
    print('dim', `  Deleted: ${collection}/${docId}`);
  });
  print('success', `Teardown complete. ${docsToDelete.length} test documents removed.`);
}

// ============================================================================
// UTILITY — SLEEP HELPER
// ============================================================================

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ============================================================================
// MAIN ENTRY POINT
// ============================================================================

async function main(): Promise<void> {
  const shouldCleanup = process.argv.includes('--cleanup');
  const startMs = Date.now();

  console.clear();
  printBanner('AirIsDrop — reconcileBackendSyncWorker Verification Suite');
  print('info', `Mode: ${shouldCleanup ? 'verify + cleanup' : 'verify only (pass --cleanup to also teardown)'}`);
  print('info', `Emulator: ${process.env.FIRESTORE_EMULATOR_HOST || 'production'}`);
  printSeparator();

  const db = initFirebase();

  try {
    // ── Phase 1: Seed ─────────────────────────────────────────────────────
    await seedTestDocuments(db);

    // ── Phase 2: Wait / Poll ──────────────────────────────────────────────
    const reachedTerminal = await waitForFunctionCompletion(db);

    if (!reachedTerminal) {
      print('warn', `Proceeding to assertions anyway with partial results.`);
    }

    // ── Phase 3: Assert ───────────────────────────────────────────────────
    const report = await runAssertions(db);

    // ── Final Report ─────────────────────────────────────────────────────
    printBanner('FINAL TEST REPORT');
    const totalDuration = `${((Date.now() - startMs) / 1000).toFixed(2)}s`;
    console.log(`  Total duration  : ${CLR.bold}${totalDuration}${CLR.reset}`);
    console.log(`  Total assertions: ${CLR.bold}${report.total}${CLR.reset}`);
    console.log(`  ${CLR.green}Passed${CLR.reset}           : ${CLR.bold}${CLR.green}${report.passed}${CLR.reset}`);
    console.log(`  ${CLR.red}Failed${CLR.reset}           : ${CLR.bold}${CLR.red}${report.failed}${CLR.reset}`);

    printSeparator();
    if (report.failed === 0) {
      print('success', `${CLR.bold}${CLR.green}ALL ASSERTIONS PASSED — Reconciliation worker is functioning correctly.${CLR.reset}`);
    } else {
      print('error', `${CLR.bold}${CLR.red}${report.failed} ASSERTION(S) FAILED — Review the reconcileWorker logic.${CLR.reset}`);
      print('dim', `Failed checks:`);
      report.results
        .filter((r) => !r.passed)
        .forEach((r) => print('error', `  [${r.docId}] ${r.scenario}: ${r.detail}`));
    }

    // ── Phase 4: Teardown (conditional) ──────────────────────────────────
    if (shouldCleanup) {
      await teardown(db);
    } else {
      printSeparator();
      print('info', `Test documents preserved. Re-run with --cleanup to remove them.`);
    }

    console.log('');
    process.exit(report.failed > 0 ? 1 : 0);
  } catch (err) {
    print('error', `Fatal error during verification: ${err instanceof Error ? err.message : String(err)}`);
    if (err instanceof Error && err.stack) {
      print('dim', err.stack);
    }
    process.exit(2);
  }
}

main();
