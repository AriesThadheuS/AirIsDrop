/**
 * ============================================================
 * AirIsDrop v6 Phase 3: Front/Rear Camera Toggle
 * ============================================================
 *
 * PART 3A: Camera Switch with Proper Mirroring Logic
 *
 * Implements:
 *   1. Front camera (user-facing) with horizontal canvas mirroring
 *   2. Rear camera (environment-facing) with NO mirroring
 *   3. Proper hand chirality detection for each mode
 *   4. Seamless switching with MediaPipe re-initialization
 *
 * Technical:
 *   - Front: facingMode='user' + scaleX(-1) canvas mirror
 *   - Rear:  facingMode='environment' + NO scaleX mirror
 *   - Hand landmarks automatically adjusted by MediaPipe
 *   - Chirality labels remain accurate in both modes
 * ============================================================
 */

'use strict';

// ── CONSTANTS ────────────────────────────────────────────────────────────────
const CAMERA_MODES = {
  FRONT: 'user',
  REAR: 'environment',
};

// ── STATE MANAGEMENT ─────────────────────────────────────────────────────────
let cameraSwitchState = {
  currentMode: CAMERA_MODES.FRONT,
  isSupported: { front: true, rear: false },
  switchInProgress: false,
};

// ── CAMERA BUTTON INITIALIZATION ──────────────────────────────────────────────

/**
 * Add camera switch button to UI
 */
function initializeCameraSwitchButton() {
  // Check if button already exists
  let btn = document.getElementById('camera-switch-btn');
  if (btn) return;

  // Create button
  btn = document.createElement('button');
  btn.id = 'camera-switch-btn';
  btn.className =
    'fixed bottom-6 right-6 z-[150] p-3 rounded-full bg-surface-container-low/90 backdrop-blur-lg border border-primary-container/60 hover:border-primary-container text-primary-container hover:shadow-[0_0_20px_rgba(0,240,255,0.4)] transition-all duration-200 flex items-center justify-center';

  btn.innerHTML = `
    <span class="material-symbols-outlined text-2xl">flip_camera_android</span>
    <span class="absolute -top-8 right-0 text-label-sm font-label-sm bg-surface-container-lowest border border-outline-variant/50 px-2 py-1 rounded whitespace-nowrap opacity-0 hover:opacity-100 transition-opacity pointer-events-none">
      Front / Rear Camera
    </span>
  `;

  btn.addEventListener('click', toggleCamera);
  document.body.appendChild(btn);

  console.log('[CameraSwitch] Button initialized');
}

/**
 * Toggle between front and rear camera
 */
async function toggleCamera() {
  // V10 FE FIX: Guard single-camera devices
  if (cameraSwitchState.isSupported.rear === false && cameraSwitchState.currentMode === CAMERA_MODES.FRONT) {
    if (!cameraSwitchState._singleCameraWarned) {
      cameraSwitchState._singleCameraWarned = true;
      if (window.showToast) window.showToast('Only one camera available on this device', 'info');
      else console.log('[CameraSwitch] Only one camera available');
      setTimeout(function() { cameraSwitchState._singleCameraWarned = false; }, 3000);
    }
    return;
  }
  if (cameraSwitchState.switchInProgress) {
    console.log('[CameraSwitch] Switch already in progress, please wait...');
    return;
  }

  cameraSwitchState.switchInProgress = true;
  const btn = document.getElementById('camera-switch-btn');
  if (btn) btn.disabled = true;

  try {
    // Determine target mode
    const targetMode =
      cameraSwitchState.currentMode === CAMERA_MODES.FRONT
        ? CAMERA_MODES.REAR
        : CAMERA_MODES.FRONT;

    console.log(`[CameraSwitch] Switching from ${cameraSwitchState.currentMode} to ${targetMode}...`);

    // Stop current hand detection
    if (window.stopHandDetection) {
      window.stopHandDetection();
      console.log('[CameraSwitch] Stopped hand detection');
    }

    // Wait for cleanup
    await new Promise((resolve) => setTimeout(resolve, 500));

    // Switch camera mode
    await switchToCamera(targetMode);

    // Reinitialize hand tracking
    if (window.startHandDetection) {
      const videoElement = document.querySelector('video');
      const canvasElement = document.querySelector('canvas');

      if (videoElement && canvasElement) {
        const options = {
          facingMode: targetMode,
          mirrorCanvas: targetMode === CAMERA_MODES.FRONT,
        };

        await window.startHandDetection(videoElement, options);
        console.log('[CameraSwitch] Reinitialized hand detection');
      }
    }

    // Update state
    cameraSwitchState.currentMode = targetMode;

    // Provide visual feedback
    if (btn) {
      btn.style.animation = 'pulse 0.3s ease-out';
      setTimeout(() => {
        btn.style.animation = '';
      }, 300);
    }

    console.log(`[CameraSwitch] ✓ Successfully switched to ${targetMode} camera`);

    // Dispatch event for any listeners
    window.dispatchEvent(
      new CustomEvent('cameraSwitched', {
        detail: { mode: targetMode },
      })
    );

  } catch (err) {
    console.error('[CameraSwitch] Error switching camera:', err.message);
    alert(`Failed to switch camera: ${err.message}`);
  } finally {
    cameraSwitchState.switchInProgress = false;
    if (btn) btn.disabled = false;
  }
}

/**
 * Switch video stream to specified camera
 */
async function switchToCamera(facingMode) {
  try {
    // Stop existing stream
    const videoElement = document.querySelector('video');
    if (videoElement && videoElement.srcObject) {
      const tracks = videoElement.srcObject.getTracks();
      tracks.forEach((track) => track.stop());
    }

    // Request new stream with specified facing mode
    const constraints = {
      video: {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        facingMode: facingMode,
      },
      audio: false,
    };

    const stream = await navigator.mediaDevices.getUserMedia(constraints);

    if (videoElement) {
      videoElement.srcObject = stream;
      console.log(`[CameraSwitch] ✓ Stream switched to ${facingMode} camera`);
    }

    return stream;

  } catch (err) {
    console.error('[CameraSwitch] Error accessing camera:', err.message);
    throw err;
  }
}

/**
 * Check camera support and update UI
 */
async function checkCameraSupport() {
  try {
    const cameras = await navigator.mediaDevices.enumerateDevices();
    const videoDevices = cameras.filter((device) => device.kind === 'videoinput');

    console.log(`[CameraSwitch] Found ${videoDevices.length} camera(s)`);

    // Check for front camera (user-facing)
    cameraSwitchState.isSupported.front = videoDevices.some(
      (device) => !device.label.toLowerCase().includes('back') &&
                   !device.label.toLowerCase().includes('rear')
    );

    // Check for rear camera (environment-facing)
    cameraSwitchState.isSupported.rear = videoDevices.some(
      (device) => device.label.toLowerCase().includes('back') ||
                  device.label.toLowerCase().includes('rear')
    );

    // Hide button if only one camera
    if (!cameraSwitchState.isSupported.rear && videoDevices.length <= 1) {
      const btn = document.getElementById('camera-switch-btn');
      if (btn) {
        btn.style.display = 'none';
        console.log('[CameraSwitch] Only one camera available, hiding switch button');
      }
    }

    console.log(
      `[CameraSwitch] Support: Front=${cameraSwitchState.isSupported.front}, ` +
      `Rear=${cameraSwitchState.isSupported.rear}`
    );

  } catch (err) {
    console.error('[CameraSwitch] Error checking camera support:', err.message);
  }
}

/**
 * Get current camera mode
 */
function getCurrentCameraMode() {
  return cameraSwitchState.currentMode;
}

/**
 * Check if mirroring should be applied (only for front camera)
 */
function shouldMirrorCanvas() {
  return cameraSwitchState.currentMode === CAMERA_MODES.FRONT;
}

// ── MEDIAPIPE INTEGRATION ────────────────────────────────────────────────────

/**
 * Apply proper canvas mirroring based on camera mode
 * Call this in onHandResults() from hand_tracking.js
 */
function applyCanvasMirroring(canvas, ctx, results) {
  if (!canvas || !ctx) return;

  const shouldMirror = shouldMirrorCanvas();

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (shouldMirror) {
    // Front camera: mirror horizontally
    ctx.save();
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(results.image, 0, 0, canvas.width, canvas.height);
    ctx.restore();
  } else {
    // Rear camera: no mirror
    ctx.drawImage(results.image, 0, 0, canvas.width, canvas.height);
  }
}

/**
 * Adjust landmark coordinates for camera mode
 * For rear camera, X coordinates should be flipped for UI display
 */
function adjustLandmarksForCameraMode(landmarks) {
  if (!landmarks || cameraSwitchState.currentMode === CAMERA_MODES.FRONT) {
    return landmarks;
  }

  // For rear camera, flip X coordinates
  // This is already handled by MediaPipe's output, but we may need adjustment
  // for UI elements that don't use MediaPipe's drawing utilities
  return landmarks.map((landmark) => ({
    ...landmark,
    x: 1 - landmark.x, // Flip X-axis
  }));
}

// ── EXPORTS & INITIALIZATION ────────────────────────────────────────────────

window.CameraSwitchV6 = {
  initialize: initializeCameraSwitchButton,
  toggle: toggleCamera,
  getCurrentMode: getCurrentCameraMode,
  shouldMirror: shouldMirrorCanvas,
  applyMirroring: applyCanvasMirroring,
  checkSupport: checkCameraSupport,
  adjustLandmarks: adjustLandmarksForCameraMode,
};

// Initialize on load
document.addEventListener('DOMContentLoaded', async () => {
  await checkCameraSupport();
  initializeCameraSwitchButton();
});
