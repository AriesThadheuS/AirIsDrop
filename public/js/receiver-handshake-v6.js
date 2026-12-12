/**
 * ============================================================
 * AirIsDrop v6 Phase 2: Receiver Closed-to-Open Handshake
 * ============================================================
 *
 * PART 2B: Receiver Biometric Handshake & AES-256-GCM Decryption
 *
 * Implements:
 *   1. Closed-to-Open hand gesture sequence detection
 *   2. AES-256-GCM decryption of transfer payload
 *   3. Modal UI for handshake confirmation
 *   4. IndexedDB logging for diagnostics
 *
 * Flow:
 *   1. Receiver sees incoming transfer alert
 *   2. Shows "Perform Handshake" modal
 *   3. Waits for: Closed Fist (GRAB) → Open Hand (UNGRAB) gesture sequence
 *   4. On successful sequence: decrypt file with AES-256-GCM key
 *   5. Auto-download decrypted file
 *   6. Log to IndexedDB + transfer_audit_history
 * ============================================================
 */

'use strict';

// ── CONSTANTS ────────────────────────────────────────────────────────────────
const GESTURE_SEQUENCE = ['CLOSED_FIST', 'OPEN_HAND'];
const GESTURE_TIMEOUT_MS = 5000; // 5 seconds per gesture in sequence
const SESSION_WINDOW_SECONDS = 60;
const AES_KEY_LENGTH = 32; // 256-bit = 32 bytes
const AES_IV_LENGTH = 12; // 96-bit IV for GCM

// ── STATE MANAGEMENT ─────────────────────────────────────────────────────────
let handshakeState = {
  isActive: false,
  sessionId: null,
  senderId: null,
  cipherKey: null,
  salt: null,
  gestureIndex: 0,
  detectedGestures: [],
  startTime: null,
  timeoutHandle: null,
};

let indexedDbInstance = null;

// ── INDEXEDDB SETUP ──────────────────────────────────────────────────────────

/**
 * Initialize IndexedDB for receiver handshake logging
 */
async function initReceiverHandshakeDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('AirIsDrop_ReceiverHandshake', 1);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      indexedDbInstance = request.result;
      console.log('[ReceiverHandshake] IndexedDB initialized');
      resolve(indexedDbInstance);
    };

    request.onupgradeneeded = (event) => {
      const db = event.target.result;

      // Create object store for handshake logs
      if (!db.objectStoreNames.contains('handshake_logs')) {
        const store = db.createObjectStore('handshake_logs', {
          keyPath: 'id',
          autoIncrement: true,
        });
        store.createIndex('sessionId', 'sessionId', { unique: false });
        store.createIndex('timestamp', 'timestamp', { unique: false });
        store.createIndex('status', 'status', { unique: false });
        console.log('[ReceiverHandshake] Object store created: handshake_logs');
      }

      // Create object store for decrypted payloads
      if (!db.objectStoreNames.contains('decrypted_payloads')) {
        const payloadStore = db.createObjectStore('decrypted_payloads', {
          keyPath: 'id',
          autoIncrement: true,
        });
        payloadStore.createIndex('sessionId', 'sessionId', { unique: true });
        payloadStore.createIndex('timestamp', 'timestamp', { unique: false });
        console.log('[ReceiverHandshake] Object store created: decrypted_payloads');
      }
    };
  });
}

/**
 * Log handshake event to IndexedDB
 */
async function logHandshakeEvent(event) {
  try {
    if (!indexedDbInstance) return;

    const tx = indexedDbInstance.transaction(['handshake_logs'], 'readwrite');
    const store = tx.objectStore('handshake_logs');

    const logEntry = {
      sessionId: handshakeState.sessionId,
      timestamp: new Date().toISOString(),
      event,
      gestureSequence: handshakeState.detectedGestures,
      elapsedMs: Date.now() - handshakeState.startTime,
    };

    store.add(logEntry);
    console.log(`[ReceiverHandshake] Logged event: ${event.status}`);
  } catch (err) {
    console.error('[ReceiverHandshake] DB log error:', err.message);
  }
}

/**
 * Store decrypted payload to IndexedDB
 */
async function storeDecryptedPayload(sessionId, fileName, decryptedData) {
  try {
    if (!indexedDbInstance) return;

    const tx = indexedDbInstance.transaction(['decrypted_payloads'], 'readwrite');
    const store = tx.objectStore('decrypted_payloads');

    const payload = {
      sessionId,
      fileName,
      decryptedData,
      timestamp: new Date().toISOString(),
      size: decryptedData.byteLength,
    };

    store.add(payload);
    console.log(`[ReceiverHandshake] Stored decrypted payload: ${fileName}`);
  } catch (err) {
    console.error('[ReceiverHandshake] Error storing payload:', err.message);
  }
}

// ── AES-256-GCM DECRYPTION ───────────────────────────────────────────────────

/**
 * Derive AES-256 key from cipher key using PBKDF2 + HKDF
 * (mirrors server-side derivation)
 */
async function deriveAesKey(cipherKey, salt) {
  try {
    // STEP 1: Encode inputs
    const encoder = new TextEncoder();
    const cipherKeyBytes = encoder.encode(cipherKey);
    const saltBytes = new Uint8Array(
      salt.match(/.{1,2}/g).map((byte) => parseInt(byte, 16))
    );

    // STEP 2: Import cipher key for PBKDF2
    const importedKey = await crypto.subtle.importKey(
      'raw',
      cipherKeyBytes,
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );

    // STEP 3: Derive 32 bytes (256 bits) using PBKDF2
    // P0 FIX: Upgrade iterations from 100k to 600k (NIST Jan 2024 recommendation)
    const derivedBits = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        hash: 'SHA-256',
        salt: saltBytes,
        iterations: 600000,  // P0 FIX: 600k iterations (NIST Jan 2024 recommendation)
      },
      importedKey,
      256
    );

    const derivedKey = new Uint8Array(derivedBits);

    console.log(`[ReceiverHandshake] ✓ AES key derived (256-bit)`);
    return derivedKey;

  } catch (err) {
    console.error('[ReceiverHandshake] Key derivation error:', err.message);
    throw err;
  }
}

/**
 * Decrypt AES-256-GCM encrypted data
 *
 * Expected format:
 *   - First 12 bytes: IV (nonce)
 *   - Next N bytes: encrypted data
 *   - Last 16 bytes: authentication tag
 */
async function decryptAes256Gcm(encryptedData, aesKey) {
  try {
    // Extract IV (first 12 bytes)
    const iv = encryptedData.slice(0, AES_IV_LENGTH);

    // Extract ciphertext and tag
    // In Web Crypto API, the tag is appended to the ciphertext during decryption
    const ciphertext = encryptedData.slice(AES_IV_LENGTH);

    // Import AES key
    const importedKey = await crypto.subtle.importKey(
      'raw',
      aesKey,
      { name: 'AES-GCM' },
      false,
      ['decrypt']
    );

    // Decrypt
    const decrypted = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: iv,
      },
      importedKey,
      ciphertext
    );

    console.log(`[ReceiverHandshake] ✓ Decryption successful (${decrypted.byteLength} bytes)`);
    return new Uint8Array(decrypted);

  } catch (err) {
    console.error('[ReceiverHandshake] Decryption error:', err.message);
    throw err;
  }
}

// ── GESTURE SEQUENCE DETECTION ───────────────────────────────────────────────

/**
 * Start receiver handshake sequence
 */
function startHandshakeSequence(sessionId, senderId, cipherKey, salt) {
  console.log(`[ReceiverHandshake] Starting handshake sequence for session ${sessionId}`);

  handshakeState = {
    isActive: true,
    sessionId,
    senderId,
    cipherKey,
    salt,
    gestureIndex: 0,
    detectedGestures: [],
    startTime: Date.now(),
    timeoutHandle: null,
  };

  // Show handshake modal
  showHandshakeModal(sessionId);

  // Set initial timeout (wait for first gesture)
  setGestureTimeout();

  // Log start
  logHandshakeEvent({
    status: 'HANDSHAKE_STARTED',
    expectedSequence: GESTURE_SEQUENCE,
  });
}

/**
 * Stop/cancel handshake sequence
 */
function cancelHandshakeSequence() {
  console.log('[ReceiverHandshake] Handshake cancelled');

  if (handshakeState.timeoutHandle) {
    clearTimeout(handshakeState.timeoutHandle);
  }

  logHandshakeEvent({
    status: 'HANDSHAKE_CANCELLED',
  });

  handshakeState.isActive = false;
  hideHandshakeModal();
}

/**
 * Set timeout for current gesture in sequence
 */
function setGestureTimeout() {
  if (handshakeState.timeoutHandle) {
    clearTimeout(handshakeState.timeoutHandle);
  }

  const currentGesture = GESTURE_SEQUENCE[handshakeState.gestureIndex];

  handshakeState.timeoutHandle = setTimeout(() => {
    console.warn(`[ReceiverHandshake] Gesture timeout: ${currentGesture} not detected within ${GESTURE_TIMEOUT_MS}ms`);

    logHandshakeEvent({
      status: 'GESTURE_TIMEOUT',
      expectedGesture: currentGesture,
      elapsedMs: GESTURE_TIMEOUT_MS,
    });

    cancelHandshakeSequence();
  }, GESTURE_TIMEOUT_MS);
}

/**
 * Process detected gesture in handshake sequence
 *
 * Called from hand-tracking.js when gesture is classified
 */
function onHandshakeGestureDetected(gesture, landmarks) {
  if (!handshakeState.isActive) {
    return;
  }

  const currentGesture = GESTURE_SEQUENCE[handshakeState.gestureIndex];

  // Check if detected gesture matches expected gesture
  if (gesture !== currentGesture) {
    // Wrong gesture — log but don't advance
    console.log(`[ReceiverHandshake] Unexpected gesture: got ${gesture}, expected ${currentGesture}`);
    return;
  }

  // Correct gesture detected
  console.log(`[ReceiverHandshake] ✓ Gesture ${handshakeState.gestureIndex + 1}/${GESTURE_SEQUENCE.length}: ${gesture}`);

  handshakeState.detectedGestures.push(gesture);
  updateHandshakeUI(gesture);

  // Advance to next gesture or complete
  if (handshakeState.gestureIndex < GESTURE_SEQUENCE.length - 1) {
    // More gestures to go
    handshakeState.gestureIndex++;
    setGestureTimeout();

    logHandshakeEvent({
      status: 'GESTURE_DETECTED',
      gesture,
      progress: `${handshakeState.gestureIndex}/${GESTURE_SEQUENCE.length}`,
    });
  } else {
    // Sequence complete!
    console.log('[ReceiverHandshake] ✓ Handshake sequence COMPLETE!');

    if (handshakeState.timeoutHandle) {
      clearTimeout(handshakeState.timeoutHandle);
    }

    logHandshakeEvent({
      status: 'HANDSHAKE_COMPLETE',
      gesture,
    });

    completeHandshakeSequence(landmarks);
  }
}

/**
 * Complete handshake and initiate decryption/download
 */
async function completeHandshakeSequence(landmarks) {
  try {
    handshakeState.isActive = false;

    // Show processing spinner
    updateHandshakeUI('PROCESSING');

    // Step 1: Derive AES key from cipher key
    console.log('[ReceiverHandshake] Deriving AES key...');
    const aesKey = await deriveAesKey(handshakeState.cipherKey, handshakeState.salt);

    // Step 2: Fetch encrypted payload from server
    console.log('[ReceiverHandshake] Fetching encrypted payload...');
    const response = await fetch(
      `/api/v1/transfer/session/${handshakeState.sessionId}/encrypted-payload`,
      {
        method: 'GET',
        headers: {
          'Content-Type': 'application/octet-stream',
        },
      }
    );

    if (!response.ok) {
      throw new Error(`Fetch failed: ${response.status} ${response.statusText}`);
    }

    const encryptedBuffer = await response.arrayBuffer();
    const encryptedData = new Uint8Array(encryptedBuffer);

    console.log(`[ReceiverHandshake] Encrypted payload received: ${encryptedData.byteLength} bytes`);

    // Step 3: Decrypt payload with AES-256-GCM
    console.log('[ReceiverHandshake] Decrypting payload with AES-256-GCM...');
    const decryptedData = await decryptAes256Gcm(encryptedData, aesKey);

    console.log(`[ReceiverHandshake] ✓ Decryption successful: ${decryptedData.byteLength} bytes`);

    // Step 4: Store to IndexedDB
    const fileName = `transfer_${handshakeState.sessionId.substring(0, 8)}.bin`;
    await storeDecryptedPayload(handshakeState.sessionId, fileName, decryptedData);

    // Step 5: Auto-download
    console.log('[ReceiverHandshake] Auto-downloading decrypted file...');
    downloadDecryptedFile(decryptedData, fileName);

    // Step 6: Log completion to server
    await logHandshakeCompletion('COMPLETED', decryptedData.byteLength);

    // Step 7: Update UI
    updateHandshakeUI('COMPLETED');
    setTimeout(() => hideHandshakeModal(), 2000);

    logHandshakeEvent({
      status: 'FILE_DOWNLOADED',
      fileName,
      decryptedSize: decryptedData.byteLength,
    });

  } catch (err) {
    console.error('[ReceiverHandshake] Handshake completion error:', err.message);

    updateHandshakeUI('ERROR', err.message);

    logHandshakeEvent({
      status: 'HANDSHAKE_FAILED',
      error: err.message,
    });

    await logHandshakeCompletion('FAILED', 0, err.message);
  }
}

/**
 * Log handshake completion to server
 */
async function logHandshakeCompletion(status, decryptedSize = 0, reason = null) {
  try {
    const response = await fetch('/api/v1/transfer/session/handshake-complete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sessionId: handshakeState.sessionId,
        receiverId: getCurrentUserId(),
        handshakeStatus: status,
        gestureSequence: handshakeState.detectedGestures,
        decryptedFileSize: decryptedSize,
        reasonIfFailed: reason,
        windowSecondsRemaining: SESSION_WINDOW_SECONDS,
      }),
    });

    if (response.ok) {
      console.log('[ReceiverHandshake] Completion logged to server');
    }
  } catch (err) {
    console.error('[ReceiverHandshake] Server logging error:', err.message);
  }
}

// ── UI MODAL ──────────────────────────────────────────────────────────────────

/**
 * Show handshake modal
 */
function showHandshakeModal(sessionId) {
  // Create modal if not exists
  let modal = document.getElementById('receiver-handshake-modal');
  if (!modal) {
    modal = createHandshakeModal();
    document.body.appendChild(modal);
  }

  modal.classList.remove('hidden');
  modal.classList.add('flex');

  // Reset progress
  updateHandshakeUI('READY');
}

/**
 * Hide handshake modal
 */
function hideHandshakeModal() {
  const modal = document.getElementById('receiver-handshake-modal');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }
}

/**
 * Update handshake modal UI
 */
function updateHandshakeUI(state, message = '') {
  const modal = document.getElementById('receiver-handshake-modal');
  if (!modal) return;

  const status = modal.querySelector('.handshake-status');
  const progress = modal.querySelector('.handshake-progress');
  const instructions = modal.querySelector('.handshake-instructions');

  if (state === 'READY') {
    status.textContent = '👋 Ready for Handshake';
    progress.innerHTML = `
      <div class="flex justify-center items-center gap-4">
        <div class="w-12 h-12 rounded-full border-2 border-primary-container/30 border-t-primary-container animate-spin"></div>
        <div>
          <div class="text-label-md font-label-md text-primary-container">Waiting for first gesture...</div>
          <div class="text-body-sm text-on-surface-variant">Show your hand to the camera</div>
        </div>
      </div>
    `;
    instructions.innerHTML = `
      <div class="space-y-2 text-body-sm">
        <div>1️⃣ <strong>Make a Closed Fist</strong> (GRAB gesture)</div>
        <div class="ml-4 text-on-surface-variant">${GESTURE_TIMEOUT_MS / 1000}s timeout</div>
        <div class="mt-3">2️⃣ <strong>Open Your Hand</strong> (UNGRAB gesture)</div>
        <div class="ml-4 text-on-surface-variant">${GESTURE_TIMEOUT_MS / 1000}s timeout</div>
      </div>
    `;
  } else if (state === 'CLOSED_FIST') {
    status.textContent = '✓ Closed Fist Detected';
    progress.innerHTML = `
      <div class="flex justify-center items-center gap-4">
        <div class="w-12 h-12 rounded-full bg-tertiary-container/20 border-2 border-tertiary-container flex items-center justify-center">
          <span class="text-2xl">✊</span>
        </div>
        <div>
          <div class="text-label-md font-label-md text-tertiary-container">Now show Open Hand...</div>
          <div class="text-body-sm text-on-surface-variant">Complete the sequence</div>
        </div>
      </div>
    `;
  } else if (state === 'OPEN_HAND') {
    status.textContent = '✓ Open Hand Detected';
    progress.innerHTML = `
      <div class="flex justify-center items-center gap-4">
        <div class="w-12 h-12 rounded-full bg-primary-container/20 border-2 border-primary-container flex items-center justify-center animate-pulse">
          <span class="text-2xl">✋</span>
        </div>
        <div>
          <div class="text-label-md font-label-md text-primary-container">Sequence complete!</div>
          <div class="text-body-sm text-on-surface-variant">Verifying and decrypting...</div>
        </div>
      </div>
    `;
  } else if (state === 'PROCESSING') {
    status.textContent = '⚙️ Processing Handshake';
    progress.innerHTML = `
      <div class="flex justify-center items-center gap-4">
        <div class="w-12 h-12 rounded-full border-2 border-primary-container/30 border-t-primary-container animate-spin"></div>
        <div>
          <div class="text-label-md font-label-md text-primary-container">Deriving AES key...</div>
          <div class="text-body-sm text-on-surface-variant">This may take a few seconds</div>
        </div>
      </div>
    `;
  } else if (state === 'COMPLETED') {
    status.textContent = '✅ Handshake Successful';
    progress.innerHTML = `
      <div class="flex justify-center items-center gap-4">
        <div class="w-12 h-12 rounded-full bg-tertiary-container/20 border-2 border-tertiary-container flex items-center justify-center">
          <span class="text-2xl animate-bounce">🎉</span>
        </div>
        <div>
          <div class="text-label-md font-label-md text-tertiary-container">File downloaded!</div>
          <div class="text-body-sm text-on-surface-variant">Closing in 2 seconds...</div>
        </div>
      </div>
    `;
  } else if (state === 'ERROR') {
    status.textContent = '❌ Handshake Failed';
    progress.innerHTML = `
      <div class="flex justify-center items-center gap-4">
        <div class="w-12 h-12 rounded-full bg-error-container/20 border-2 border-error flex items-center justify-center">
          <span class="text-2xl">⚠️</span>
        </div>
        <div>
          <div class="text-label-md font-label-md text-error">${message || 'Something went wrong'}</div>
          <div class="text-body-sm text-on-surface-variant">Please try again</div>
        </div>
      </div>
    `;
  }
}

/**
 * Create handshake modal element
 */
function createHandshakeModal() {
  const modal = document.createElement('div');
  modal.id = 'receiver-handshake-modal';
  modal.className =
    'fixed inset-0 z-[100] hidden flex-col items-center justify-center bg-black/60 backdrop-blur-sm';

  modal.innerHTML = `
    <div class="relative w-full max-w-md mx-auto px-4">
      <div class="bg-surface-container-low/95 backdrop-blur-[28px] border border-primary-container/50 rounded-2xl p-space-lg shadow-[0_0_50px_rgba(0,240,255,0.3)]">
        <!-- Header -->
        <div class="flex items-center justify-between mb-space-md pb-space-md border-b border-outline-variant/30">
          <h2 class="text-headline-md font-headline-md font-bold text-on-surface">Biometric Handshake</h2>
          <button id="handshake-close-btn" class="p-1 hover:bg-surface-container rounded-lg transition-colors">
            <span class="material-symbols-outlined text-on-surface-variant">close</span>
          </button>
        </div>

        <!-- Status -->
        <div class="mb-space-lg">
          <h3 class="handshake-status text-body-lg font-semibold text-primary-container mb-3 text-center">
            Preparing...
          </h3>
        </div>

        <!-- Progress -->
        <div class="handshake-progress mb-space-lg p-space-md bg-surface-container-lowest/80 rounded-xl border border-outline-variant/30">
          <div class="flex justify-center">
            <div class="w-10 h-10 rounded-full border-2 border-primary-container/30 border-t-primary-container animate-spin"></div>
          </div>
        </div>

        <!-- Instructions -->
        <div class="handshake-instructions bg-tertiary-container/10 border border-tertiary-container/30 rounded-lg p-space-md mb-space-md text-on-surface-variant">
          Loading...
        </div>

        <!-- Cancel Button -->
        <button
          class="w-full py-2.5 px-4 rounded-lg bg-surface-container-highest hover:bg-surface-container border border-outline-variant/50 text-on-surface font-label-md font-semibold transition-colors"
          onclick="cancelHandshakeSequence()"
        >
          Cancel Handshake
        </button>

        <!-- Timer -->
        <div class="mt-space-md text-center text-label-sm text-on-surface-variant">
          <span class="material-symbols-outlined text-[14px] align-middle mr-1">timer</span>
          Timeout: <span class="font-mono font-semibold" id="handshake-timer">${GESTURE_TIMEOUT_MS / 1000}s</span>
        </div>
      </div>
    </div>
  `;

  // Add close button handler
  modal.querySelector('#handshake-close-btn').addEventListener('click', cancelHandshakeSequence);

  return modal;
}

/**
 * Download decrypted file to user's device
 */
function downloadDecryptedFile(decryptedData, fileName) {
  const blob = new Blob([decryptedData], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);

  console.log(`[ReceiverHandshake] Downloaded: ${fileName}`);
}

/**
 * Get current user ID (stub — implement based on auth)
 */
function getCurrentUserId() {
  // TODO: Get from Firebase auth or session
  return 'receiver-user-id';
}

// ── EXPORTS / INTEGRATION ────────────────────────────────────────────────────
window.ReceiverHandshakeV6 = {
  initReceiverHandshakeDB,
  startHandshakeSequence,
  cancelHandshakeSequence,
  onHandshakeGestureDetected,
  showHandshakeModal,
  hideHandshakeModal,
};

// ── GESTURE EVENT LISTENER ───────────────────────────────────────────────────

/**
 * Listen for hand gesture events from hand-tracking.js
 * Integrate detected gestures into handshake sequence
 */
window.addEventListener('handGesture', (event) => {
  const { gesture, landmarks } = event.detail;

  // Only process gestures if handshake is active
  if (!handshakeState.isActive) {
    return;
  }

  // Map gesture names for consistency
  let mappedGesture = null;
  if (gesture === 'CLOSED_FIST' || gesture === 'GRAB') {
    mappedGesture = 'CLOSED_FIST';
  } else if (gesture === 'OPEN_HAND' || gesture === 'UNGRAB') {
    mappedGesture = 'OPEN_HAND';
  }

  if (mappedGesture) {
    onHandshakeGestureDetected(mappedGesture, landmarks);
  }
});

// Initialize on load
document.addEventListener('DOMContentLoaded', () => {
  initReceiverHandshakeDB().catch((err) =>
    console.error('[ReceiverHandshake] DB init error:', err)
  );
});
