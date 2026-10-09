import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import axios, { AxiosError } from 'axios';

// Ensure Firebase Admin SDK is initialized
if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

// ============================================================================
// TYPE DEFINITIONS & INTERFACES
// ============================================================================

export interface PendingUserPayload {
  uid: string;
  email: string;
  name: string;
  displayName?: string;
  authProvider?: string;
  action?: 'CREATE' | 'UPDATE' | 'DELETE';
  createdAt?: admin.firestore.Timestamp;
}

export interface PendingSyncDocument {
  id: string;
  status: 'pending' | 'completed' | 'failed';
  synced: boolean;
  retryCount: number;
  errorMessage?: string;
  payload: PendingUserPayload;
  queuedAt: admin.firestore.Timestamp;
  syncedAt?: admin.firestore.Timestamp;
  updatedAt?: admin.firestore.Timestamp;
}

export interface ReconciliationSummary {
  batchId: string;
  processedCount: number;
  successCount: number;
  failedCount: number;
  durationMs: number;
  timestamp: string;
}

// ============================================================================
// CONFIGURATION & CONSTANTS
// ============================================================================

const CONFIG = {
  BATCH_SIZE: 50,
  HTTP_TIMEOUT_MS: 5000,
  MAX_RETRIES: 3,
  BACKOFF_INITIAL_DELAY_MS: 500,
  BACKOFF_FACTOR: 2,
  BACKEND_URL: process.env.MYSQL_BACKEND_URL || 'https://airisdrop.web.app/api/v1/users',
  INTERNAL_API_SECRET: process.env.INTERNAL_API_SECRET || 'airisdrop_internal_sync_secret',
};

// ============================================================================
// STRUCTURED LOGGING HELPER (Google Cloud Logging Compatible)
// ============================================================================

enum LogSeverity {
  INFO = 'INFO',
  WARNING = 'WARNING',
  ERROR = 'ERROR',
  DEBUG = 'DEBUG',
}

function logStructured(
  severity: LogSeverity,
  message: string,
  context: Record<string, unknown> = {}
): void {
  const logEntry = {
    severity,
    message,
    component: 'FirestoreQueueReconciler',
    timestamp: new Date().toISOString(),
    ...context,
  };
  console.log(JSON.stringify(logEntry));
}

// ============================================================================
// RETRY & EXPONENTIAL BACKOFF HELPER
// ============================================================================

async function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function postUserSyncWithRetry(
  payload: PendingUserPayload,
  docId: string
): Promise<{ success: boolean; errorMessage?: string; attempts: number }> {
  let attempt = 0;
  let lastError = '';

  while (attempt < CONFIG.MAX_RETRIES) {
    attempt++;
    const currentDelay = CONFIG.BACKOFF_INITIAL_DELAY_MS * Math.pow(CONFIG.BACKOFF_FACTOR, attempt - 1);

    try {
      logStructured(LogSeverity.DEBUG, `Posting payload to backend (Attempt ${attempt}/${CONFIG.MAX_RETRIES})`, {
        docId,
        uid: payload.uid,
        attempt,
        delayMs: currentDelay,
      });

      const response = await axios.post(CONFIG.BACKEND_URL, payload, {
        timeout: CONFIG.HTTP_TIMEOUT_MS,
        headers: {
          'Content-Type': 'application/json',
          'X-Internal-Sync-Secret': CONFIG.INTERNAL_API_SECRET,
          'User-Agent': 'AirIsDrop-CloudFunction-QueueReconciler/1.0',
        },
      });

      if (response.status === 200 || response.status === 201) {
        logStructured(LogSeverity.INFO, `Successfully synced user record to MySQL backend`, {
          docId,
          uid: payload.uid,
          statusCode: response.status,
          attempts: attempt,
        });
        return { success: true, attempts: attempt };
      }

      lastError = `Unexpected HTTP Status ${response.status}: ${JSON.stringify(response.data)}`;
    } catch (err: unknown) {
      if (axios.isAxiosError(err)) {
        const axiosErr = err as AxiosError;
        if (axiosErr.code === 'ECONNABORTED') {
          lastError = `HTTP POST timed out after ${CONFIG.HTTP_TIMEOUT_MS}ms`;
        } else if (axiosErr.response) {
          lastError = `HTTP ${axiosErr.response.status} Error: ${JSON.stringify(axiosErr.response.data)}`;
        } else {
          lastError = `Network / Connection Error: ${axiosErr.message}`;
        }
      } else if (err instanceof Error) {
        lastError = err.message;
      } else {
        lastError = String(err);
      }

      logStructured(LogSeverity.WARNING, `Sync attempt ${attempt} failed for document ${docId}`, {
        docId,
        uid: payload.uid,
        attempt,
        error: lastError,
      });
    }

    if (attempt < CONFIG.MAX_RETRIES) {
      await delay(currentDelay);
    }
  }

  return { success: false, errorMessage: lastError, attempts: attempt };
}

// ============================================================================
// MAIN RECONCILIATION PROCESSOR
// ============================================================================

export async function processPendingSyncQueue(): Promise<ReconciliationSummary> {
  const startTime = Date.now();
  const batchId = `reconcile_${startTime}_${Math.random().toString(36).substring(2, 7)}`;

  logStructured(LogSeverity.INFO, `Starting queue reconciliation job`, { batchId });

  let processedCount = 0;
  let successCount = 0;
  let failedCount = 0;

  try {
    // 1. Query documents where status == "pending" or synced == false in batches of 50
    const snapshot = await db
      .collection('pending_backend_sync')
      .where('synced', '==', false)
      .limit(CONFIG.BATCH_SIZE)
      .get();

    if (snapshot.empty) {
      logStructured(LogSeverity.INFO, `No pending backend sync records found`, { batchId });
      return {
        batchId,
        processedCount: 0,
        successCount: 0,
        failedCount: 0,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }

    logStructured(LogSeverity.INFO, `Fetched ${snapshot.docs.length} pending records for processing`, {
      batchId,
      docCount: snapshot.docs.length,
    });

    // 2. Iterate and process each record gracefully without crashing the batch
    for (const doc of snapshot.docs) {
      processedCount++;
      const data = doc.data() as PendingSyncDocument;
      const docId = doc.id;
      const currentRetryCount = (data.retryCount || 0) + 1;

      const payload: PendingUserPayload = data.payload || {
        uid: (data as any).uid || docId,
        email: (data as any).email || '',
        name: (data as any).name || (data as any).displayName || 'User',
        authProvider: (data as any).authProvider || 'email',
        action: 'CREATE',
      };

      // Execute Axios HTTP POST with exponential backoff retries
      const result = await postUserSyncWithRetry(payload, docId);

      const batchOp = db.batch();
      const docRef = db.collection('pending_backend_sync').doc(docId);

      if (result.success) {
        successCount++;
        batchOp.update(docRef, {
          status: 'completed',
          synced: true,
          syncedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          attemptsTaken: result.attempts,
          errorMessage: admin.firestore.FieldValue.delete(),
        });
      } else {
        failedCount++;
        const isMaxRetriesReached = currentRetryCount >= CONFIG.MAX_RETRIES;
        batchOp.update(docRef, {
          status: isMaxRetriesReached ? 'failed' : 'pending',
          retryCount: currentRetryCount,
          errorMessage: result.errorMessage || 'Unknown persistent sync error',
          lastAttemptAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }

      await batchOp.commit();
    }
  } catch (globalErr: unknown) {
    logStructured(LogSeverity.ERROR, `Catastrophic error during queue reconciliation batch`, {
      batchId,
      error: globalErr instanceof Error ? globalErr.message : String(globalErr),
    });
  }

  const durationMs = Date.now() - startTime;
  const summary: ReconciliationSummary = {
    batchId,
    processedCount,
    successCount,
    failedCount,
    durationMs,
    timestamp: new Date().toISOString(),
  };

  logStructured(LogSeverity.INFO, `Completed queue reconciliation batch`, summary as unknown as Record<string, unknown>);
  return summary;
}

// ============================================================================
// FIREBASE SCHEDULED CLOUD FUNCTION ENTRYPOINT (PubSub Every 15 Mins)
// ============================================================================

export const reconcilePendingBackendSyncQueue = functions.pubsub
  .schedule('every 15 minutes')
  .timeZone('UTC')
  .onRun(async (context) => {
    logStructured(LogSeverity.INFO, `Triggered reconcilePendingBackendSyncQueue scheduled function`, {
      eventId: context.eventId,
      timestamp: context.timestamp,
    });

    const summary = await processPendingSyncQueue();
    return summary;
  });
