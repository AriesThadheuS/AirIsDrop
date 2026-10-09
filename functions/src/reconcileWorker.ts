import { onSchedule } from 'firebase-functions/v2/scheduler';
import * as logger from 'firebase-functions/logger';
import * as admin from 'firebase-admin';
import axios, { AxiosError } from 'axios';

// Ensure Firebase Admin SDK initialization
if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

// ============================================================================
// TYPE DEFINITIONS & INTERFACES
// ============================================================================

export type SyncStatus = 'pending' | 'failed_retryable' | 'synced' | 'moved_to_dlq';

export interface AxiosSyncPayload {
  uid: string;
  email: string;
  name: string;
  displayName?: string;
  authProvider?: string;
  action?: 'CREATE' | 'UPDATE' | 'DELETE';
  metadata?: Record<string, unknown>;
}

export interface PendingSyncRecord {
  id: string;
  status: SyncStatus;
  retryCount: number;
  payload: AxiosSyncPayload;
  queuedAt: admin.firestore.Timestamp;
  nextRetryAt?: admin.firestore.Timestamp;
  lastError?: {
    statusCode?: number;
    message: string;
    code?: string;
    timestamp: string;
  };
  syncedAt?: admin.firestore.Timestamp;
  updatedAt?: admin.firestore.Timestamp;
}

export interface DLQRecord {
  originalDocId: string;
  status: 'escalated_to_dlq';
  retryCount: number;
  payload: AxiosSyncPayload;
  originalQueuedAt: admin.firestore.Timestamp;
  escalatedAt: admin.firestore.FieldValue;
  finalError: {
    statusCode?: number;
    message: string;
    code?: string;
    stackTrace?: string;
    timestamp: string;
  };
  environment: string;
}

export interface ProcessingResult {
  docId: string;
  status: 'synced' | 'failed_retryable' | 'moved_to_dlq';
  attemptsCount: number;
  error?: string;
}

// ============================================================================
// CONFIGURATION CONSTANTS
// ============================================================================

const CONFIG = {
  BATCH_SIZE: 50,
  HTTP_TIMEOUT_MS: 5000,
  MAX_RETRIES: 5,
  BASE_BACKOFF_SECONDS: 60, // 2^retryCount * 60 seconds
  MAX_JITTER_SECONDS: 15,
  TARGET_ENDPOINT: process.env.MYSQL_BACKEND_URL || 'https://api.yourdomain.com/api/v1/users',
  INTERNAL_SECRET: process.env.INTERNAL_API_SECRET || 'airisdrop_production_sync_secret',
};

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

/**
 * Calculates exponential backoff with random jitter in milliseconds.
 * Formula: nextRetryAt = currentTime + (2^retryCount * 60s) + jitter
 */
function calculateNextRetryTimestamp(retryCount: number): admin.firestore.Timestamp {
  const now = Date.now();
  const backoffSeconds = Math.pow(2, retryCount) * CONFIG.BASE_BACKOFF_SECONDS;
  const jitterSeconds = Math.floor(Math.random() * CONFIG.MAX_JITTER_SECONDS);
  const totalDelayMs = (backoffSeconds + jitterSeconds) * 1000;
  return admin.firestore.Timestamp.fromMillis(now + totalDelayMs);
}

// ============================================================================
// WORKER PROCESSING LOGIC
// ============================================================================

/**
 * Processes a single pending sync document cleanly with failure isolation.
 */
async function processSingleRecord(
  doc: admin.firestore.QueryDocumentSnapshot
): Promise<ProcessingResult> {
  const docId = doc.id;
  const data = doc.data() as PendingSyncRecord;
  const currentRetryCount = data.retryCount || 0;

  const payload: AxiosSyncPayload = data.payload || {
    uid: (data as any).uid || docId,
    email: (data as any).email || '',
    name: (data as any).name || (data as any).displayName || 'User',
    authProvider: (data as any).authProvider || 'email',
    action: 'CREATE',
  };

  try {
    logger.info(`Sending registration payload to backend`, {
      docId,
      uid: payload.uid,
      retryCount: currentRetryCount,
      endpoint: CONFIG.TARGET_ENDPOINT,
    });

    const response = await axios.post(CONFIG.TARGET_ENDPOINT, payload, {
      timeout: CONFIG.HTTP_TIMEOUT_MS,
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Sync-Secret': CONFIG.INTERNAL_SECRET,
        'User-Agent': 'AirIsDrop-CloudFunction-v2-Reconciler/2.0',
      },
    });

    if (response.status === 200 || response.status === 201) {
      // ── D. SUCCESS PATH ──
      const docRef = db.collection('pending_backend_sync').doc(docId);
      await docRef.update({
        status: 'synced',
        syncedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        'lastError': admin.firestore.FieldValue.delete(),
      });

      logger.info(`Successfully synced record to MySQL service`, {
        docId,
        uid: payload.uid,
        statusCode: response.status,
      });

      return { docId, status: 'synced', attemptsCount: currentRetryCount };
    }

    throw new Error(`Unexpected HTTP status code: ${response.status}`);
  } catch (err: unknown) {
    const nextRetryCount = currentRetryCount + 1;
    let statusCode: number | undefined;
    let errorCode: string | undefined;
    let errorMessage = '';
    let stackTrace = '';

    if (axios.isAxiosError(err)) {
      const axiosErr = err as AxiosError;
      statusCode = axiosErr.response?.status;
      errorCode = axiosErr.code || 'AXIOS_HTTP_ERROR';
      if (axiosErr.code === 'ECONNABORTED') {
        errorMessage = `HTTP POST timed out after ${CONFIG.HTTP_TIMEOUT_MS}ms`;
      } else if (axiosErr.response) {
        errorMessage = `Backend HTTP ${axiosErr.response.status}: ${JSON.stringify(axiosErr.response.data)}`;
      } else {
        errorMessage = `Network connectivity error: ${axiosErr.message}`;
      }
      stackTrace = axiosErr.stack || '';
    } else if (err instanceof Error) {
      errorMessage = err.message;
      stackTrace = err.stack || '';
    } else {
      errorMessage = String(err);
    }

    // ── C. DEAD-LETTER QUEUE (DLQ) ESCALATION (retryCount >= 5) ──
    if (nextRetryCount >= CONFIG.MAX_RETRIES) {
      logger.error(
        `Max retries reached (${nextRetryCount}/${CONFIG.MAX_RETRIES}). Escalating record ${docId} to DLQ`,
        {
          '@type': 'type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent',
          serviceContext: { service: 'reconcileBackendSyncWorker', version: '2.0.0' },
          context: {
            user: payload.uid,
            httpRequest: { url: CONFIG.TARGET_ENDPOINT, method: 'POST', responseStatusCode: statusCode },
          },
          message: `DLQ Escalation for User ${payload.uid}: ${errorMessage}\nStack: ${stackTrace}`,
          docId,
          uid: payload.uid,
          retryCount: nextRetryCount,
        }
      );

      const batch = db.batch();
      const dlqRef = db.collection('dlq_backend_sync').doc(`dlq_${docId}`);
      const originalRef = db.collection('pending_backend_sync').doc(docId);

      const dlqData: DLQRecord = {
        originalDocId: docId,
        status: 'escalated_to_dlq',
        retryCount: nextRetryCount,
        payload,
        originalQueuedAt: data.queuedAt || admin.firestore.Timestamp.now(),
        escalatedAt: admin.firestore.FieldValue.serverTimestamp(),
        finalError: {
          statusCode,
          message: errorMessage,
          code: errorCode,
          stackTrace,
          timestamp: new Date().toISOString(),
        },
        environment: process.env.NODE_ENV || 'production',
      };

      batch.set(dlqRef, dlqData);
      batch.update(originalRef, {
        status: 'moved_to_dlq',
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        retryCount: nextRetryCount,
      });

      await batch.commit();
      return { docId, status: 'moved_to_dlq', attemptsCount: nextRetryCount, error: errorMessage };
    }

    // ── B. FAIL RETRYABLE PATH (retryCount < 5) ──
    const nextRetryAt = calculateNextRetryTimestamp(nextRetryCount);
    logger.warn(`Sync attempt failed for doc ${docId}. Scheduling retry #${nextRetryCount}`, {
      docId,
      uid: payload.uid,
      nextRetryCount,
      nextRetryAt: nextRetryAt.toDate().toISOString(),
      error: errorMessage,
    });

    const docRef = db.collection('pending_backend_sync').doc(docId);
    await docRef.update({
      status: 'failed_retryable',
      retryCount: nextRetryCount,
      nextRetryAt,
      lastError: {
        statusCode,
        message: errorMessage,
        code: errorCode,
        timestamp: new Date().toISOString(),
      },
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    return { docId, status: 'failed_retryable', attemptsCount: nextRetryCount, error: errorMessage };
  }
}

// ============================================================================
// MAIN BATCH RECONCILIATION EXECUTOR
// ============================================================================

export async function runReconciler(): Promise<{
  processed: number;
  synced: number;
  failedRetryable: number;
  movedToDlq: number;
}> {
  const now = admin.firestore.Timestamp.now();

  logger.info(`Starting v2 Scheduled Reconciliation Job`, {
    timestamp: now.toDate().toISOString(),
    batchSizeLimit: CONFIG.BATCH_SIZE,
  });

  // Query records where status IN ['pending', 'failed_retryable']
  const snapshot = await db
    .collection('pending_backend_sync')
    .where('status', 'in', ['pending', 'failed_retryable'])
    .limit(CONFIG.BATCH_SIZE)
    .get();

  if (snapshot.empty) {
    logger.info(`No records eligible for backend synchronization queue.`);
    return { processed: 0, synced: 0, failedRetryable: 0, movedToDlq: 0 };
  }

  // Filter records that are ready for retry (nextRetryAt <= now or absent)
  const eligibleDocs = snapshot.docs.filter((doc) => {
    const data = doc.data() as PendingSyncRecord;
    if (!data.nextRetryAt) return true;
    return data.nextRetryAt.toMillis() <= now.toMillis();
  });

  logger.info(`Fetched ${snapshot.docs.length} documents, ${eligibleDocs.length} eligible for processing`);

  // Process items concurrently using Promise.allSettled()
  const results = await Promise.allSettled(
    eligibleDocs.map((doc) => processSingleRecord(doc))
  );

  let synced = 0;
  let failedRetryable = 0;
  let movedToDlq = 0;

  results.forEach((res, idx) => {
    if (res.status === 'fulfilled') {
      const val = res.value;
      if (val.status === 'synced') synced++;
      else if (val.status === 'failed_retryable') failedRetryable++;
      else if (val.status === 'moved_to_dlq') movedToDlq++;
    } else {
      logger.error(`Unhandled rejection for item at index ${idx}`, {
        reason: res.reason instanceof Error ? res.reason.message : String(res.reason),
      });
    }
  });

  const summary = {
    processed: eligibleDocs.length,
    synced,
    failedRetryable,
    movedToDlq,
  };

  logger.info(`Completed Scheduled Reconciliation Execution`, summary);
  return summary;
}

// ============================================================================
// FIREBASE SCHEDULED FUNCTION ENTRYPOINT (v2 onSchedule — Every 10 Mins)
// ============================================================================

export const reconcileBackendSyncWorker = onSchedule(
  {
    schedule: 'every 10 minutes',
    timeZone: 'UTC',
    retryCount: 1,
    maxInstances: 1,
    memory: '256MiB',
    timeoutSeconds: 300,
  },
  async (event) => {
    logger.info(`Cloud Function v2 Triggered: reconcileBackendSyncWorker`, {
      eventId: event.id,
      scheduleTime: event.scheduleTime,
    });

    const summary = await runReconciler();
    return summary;
  }
);
