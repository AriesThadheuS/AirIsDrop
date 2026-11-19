/**
 * ============================================================
 * AirIsDrop v6 Phase 3: Floating File Capsule Tracker
 * ============================================================
 *
 * PART 3A: Hand-Tracking File Capsule Following Closed Fist
 *
 * Implements:
 *   1. Floating capsule visualization for staged files
 *   2. Real-time position tracking (follows palm center)
 *   3. Auto-transfer trigger on edge detection or 1.0s grab lock
 *   4. Smooth animation with cyberpunk UI
 *
 * Flow:
 *   1. File staged in sender.html
 *   2. User performs Open Hand → Closed Fist (GRAB)
 *   3. Capsule appears and follows palm center (landmark[9])
 *   4. If held >1.0s or moved past screen edge: trigger transfer
 * ============================================================
 */

'use strict';

// ── CONSTANTS ────────────────────────────────────────────────────────────────
const GRAB_HOLD_TIME_MS = 1000; // 1 second to trigger transfer
const SCREEN_EDGE_THRESHOLD = 50; // pixels from edge to trigger
const CAPSULE_SIZE = 80; // pixels
const CAPSULE_TRAIL_LENGTH = 5; // number of trail points

// ── STATE MANAGEMENT ─────────────────────────────────────────────────────────
let capsuleState = {
  isActive: false,
  fileName: null,
  fileSize: null,
  currentX: 0,
  currentY: 0,
  grabStartTime: null,
  grabHoldTimer: null,
  trail: [], // for motion trail effect
  _rafId: null, // V10 FIX: RAF handle for cancelAnimationFrame on cleanup
};

let canvasContext = null;

// ── FLOATING CAPSULE CREATION ────────────────────────────────────────────────

/**
 * Initialize floating capsule (create DOM element)
 */
function initializeFloatingCapsule() {
  // Create capsule element if not exists
  let capsule = document.getElementById('floating-grab-capsule');
  if (capsule) {
    return;
  }

  capsule = document.createElement('div');
  capsule.id = 'floating-grab-capsule';
  capsule.className =
    'fixed z-[200] pointer-events-none hidden';

  capsule.innerHTML = `
    <div class="relative w-${CAPSULE_SIZE} h-${CAPSULE_SIZE} rounded-2xl">
      <!-- Outer glow -->
      <div class="absolute inset-0 rounded-2xl bg-gradient-to-br from-primary-container via-secondary-container to-primary-container/60 blur-xl opacity-70 animate-pulse-ring"></div>
      
      <!-- Main capsule -->
      <div class="absolute inset-0 rounded-2xl bg-surface-container-low/95 backdrop-blur-xl border-2 border-primary-container/80 shadow-[0_0_40px_rgba(0,240,255,0.6)] flex flex-col items-center justify-center p-2 overflow-hidden">
        <!-- Lock icon indicator -->
        <div class="absolute top-1 left-1 w-4 h-4 rounded-full bg-primary-container/30 border border-primary-container flex items-center justify-center">
          <span class="material-symbols-outlined text-[10px] text-primary-container">lock</span>
        </div>
        
        <!-- File icon -->
        <span class="material-symbols-outlined text-2xl text-primary-container mb-1" style="font-variation-settings:'FILL' 1">inventory_2</span>
        
        <!-- File name (truncated) -->
        <div class="text-[9px] font-mono text-on-surface text-center truncate w-full px-1 capsule-filename">file.bin</div>
        
        <!-- File size -->
        <div class="text-[8px] text-on-surface-variant text-center capsule-filesize">0 KB</div>
      </div>
      
      <!-- Motion trail (subtle) -->
      <div class="absolute inset-0 rounded-full border border-primary-container/20 capsule-trail" style="animation: pulse 2s ease-in-out infinite; opacity: 0.4;"></div>
    </div>
  `;

  document.body.appendChild(capsule);
  console.log('[FloatingCapsule] Initialized');
}

/**
 * Show floating capsule with file info
 */
function showFloatingCapsule(fileName, fileSize) {
  initializeFloatingCapsule();

  const capsule = document.getElementById('floating-grab-capsule');
  if (!capsule) return;

  // Update file info
  capsule.querySelector('.capsule-filename').textContent = truncateFileName(fileName, 12);
  capsule.querySelector('.capsule-filesize').textContent = formatFileSize(fileSize);

  // Store state
  capsuleState.isActive = true;
  capsuleState.fileName = fileName;
  capsuleState.fileSize = fileSize;
  capsuleState.grabStartTime = null;
  capsuleState.trail = [];

  capsule.classList.remove('hidden');
  console.log(`[FloatingCapsule] Showing: ${fileName} (${formatFileSize(fileSize)})`);
}

/**
 * Hide floating capsule
 */
function hideFloatingCapsule() {
  // V10 FIX: Cancel any pending animation frame before hiding
  if (capsuleState._rafId) { cancelAnimationFrame(capsuleState._rafId); capsuleState._rafId = null; }
  const capsule = document.getElementById('floating-grab-capsule');
  if (capsule) {
    capsule.classList.add('hidden');
  }

  capsuleState.isActive = false;

  // Clear any pending grab timer
  if (capsuleState.grabHoldTimer) {
    clearTimeout(capsuleState.grabHoldTimer);
    capsuleState.grabHoldTimer = null;
  }

  console.log('[FloatingCapsule] Hidden');
}

/**
 * Update capsule position (follows palm center)
 */
function updateCapsulePosition(palmX, palmY, canvasWidth, canvasHeight) {
  if (!capsuleState.isActive) return;

  const capsule = document.getElementById('floating-grab-capsule');
  if (!capsule) return;

  // Mirror X-axis for front camera (selfie mode)
  const mirroredX = canvasWidth - palmX;

  // Convert canvas coordinates to viewport coordinates
  // Assuming canvas is full width/height
  const viewportX = mirroredX;
  const viewportY = palmY;

  // Update capsule position
  capsule.style.left = `${viewportX - CAPSULE_SIZE / 2}px`;
  capsule.style.top = `${viewportY - CAPSULE_SIZE / 2}px`;

  // Add to trail for motion effect
  capsuleState.trail.push({ x: viewportX, y: viewportY, time: Date.now() });
  if (capsuleState.trail.length > CAPSULE_TRAIL_LENGTH) {
    capsuleState.trail.shift();
  }

  // Check if near screen edge
  checkScreenEdgeTrigger(viewportX, viewportY, window.innerWidth, window.innerHeight);
}

/**
 * Detect closed fist GRAB and start hold timer
 */
function onGrabGestureDetected(landmarks) {
  if (!capsuleState.isActive) return;

  // Extract palm center (landmark 9 = palm center)
  if (!landmarks || landmarks.length < 10) return;

  const palm = landmarks[9];
  if (!palm) return;

  // Start grab timer if not already started
  if (!capsuleState.grabStartTime) {
    capsuleState.grabStartTime = Date.now();
    console.log('[FloatingCapsule] GRAB detected, starting 1.0s hold timer');

    // Set timer for 1.0s hold to trigger transfer
    capsuleState.grabHoldTimer = setTimeout(() => {
      if (capsuleState.isActive) {
        console.log('[FloatingCapsule] Grab held for 1.0s → Trigger transfer');
        triggerTransferFromCapsule();
      }
    }, GRAB_HOLD_TIME_MS);
  }
}

/**
 * Detect open hand (UNGRAB) and cancel grab timer
 */
function onUnGrabGestureDetected() {
  if (!capsuleState.isActive) return;

  if (capsuleState.grabHoldTimer) {
    clearTimeout(capsuleState.grabHoldTimer);
    capsuleState.grabHoldTimer = null;
  }

  capsuleState.grabStartTime = null;
  console.log('[FloatingCapsule] UNGRAB detected, grab timer cancelled');
}

/**
 * Check if capsule is near screen edge and trigger transfer
 */
function checkScreenEdgeTrigger(x, y, viewportW, viewportH) {
  const isNearEdge =
    x < SCREEN_EDGE_THRESHOLD ||
    x > viewportW - SCREEN_EDGE_THRESHOLD ||
    y < SCREEN_EDGE_THRESHOLD ||
    y > viewportH - SCREEN_EDGE_THRESHOLD;

  if (isNearEdge) {
    console.log('[FloatingCapsule] Capsule near screen edge → Trigger transfer');
    triggerTransferFromCapsule();
  }
}

/**
 * Trigger transfer broadcast when conditions met
 */
async function triggerTransferFromCapsule() {
  if (!capsuleState.isActive) return;

  // Clear timer
  if (capsuleState.grabHoldTimer) {
    clearTimeout(capsuleState.grabHoldTimer);
    capsuleState.grabHoldTimer = null;
  }

  console.log('[FloatingCapsule] Triggering transfer broadcast...');

  try {
    // Dispatch custom event for sender.html to handle transfer
    window.dispatchEvent(
      new CustomEvent('capsuleTriggerTransfer', {
        detail: {
          fileName: capsuleState.fileName,
          fileSize: capsuleState.fileSize,
        },
      })
    );

    // Animate capsule to indicate transfer started
    const capsule = document.getElementById('floating-grab-capsule');
    if (capsule) {
      capsule.style.animation = 'pulse 0.5s ease-out 3';
    }

    // Hide after animation
    setTimeout(() => hideFloatingCapsule(), 1500);

    console.log('[FloatingCapsule] Transfer triggered successfully');
  } catch (err) {
    console.error('[FloatingCapsule] Transfer trigger error:', err.message);
  }
}

// ── GESTURE EVENT LISTENERS ──────────────────────────────────────────────────

/**
 * Listen for hand gesture events from hand_tracking.js
 */
window.addEventListener('handGesture', (event) => {
  const { gesture, landmarks, handedness } = event.detail;

  if (!capsuleState.isActive) {
    return;
  }

  // Map gesture names
  if (gesture === 'CLOSED_FIST' || gesture === 'GRAB') {
    onGrabGestureDetected(landmarks);
  } else if (gesture === 'OPEN_HAND' || gesture === 'UNGRAB') {
    onUnGrabGestureDetected();
  }
});

// ── HELPER FUNCTIONS ────────────────────────────────────────────────────────

/**
 * Truncate file name to max length
 */
function truncateFileName(name, maxLen) {
  if (name.length <= maxLen) return name;
  return name.substring(0, maxLen - 3) + '...';
}

/**
 * Format file size in human-readable format
 */
function formatFileSize(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return Math.round((bytes / Math.pow(k, i)) * 10) / 10 + ' ' + sizes[i];
}

// ── EXPORTS ──────────────────────────────────────────────────────────────────
window.FloatingCapsuleV6 = {
  initialize: initializeFloatingCapsule,
  show: showFloatingCapsule,
  hide: hideFloatingCapsule,
  updatePosition: updateCapsulePosition,
};

// Initialize on load
document.addEventListener('DOMContentLoaded', () => {
  initializeFloatingCapsule();
});
