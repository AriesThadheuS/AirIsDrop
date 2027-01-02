/**
 * AirIsDrop - MediaPipe Hand Gesture Recognition
 * Handles hand landmark detection, biometric hash generation, and gesture recognition
 */

// Resolve backend API base URL (supports Firebase Hosting -> Render split-origin)
function _getHandTrackingApiBase() {
    if (typeof window.__AIRISDROP_API_BASE !== 'undefined' && window.__AIRISDROP_API_BASE) {
        return window.__AIRISDROP_API_BASE.replace(/\/+$/, '');
    }
    if (typeof window._API_BASE !== 'undefined' && window._API_BASE) {
        return window._API_BASE.replace(/\/+$/, '');
    }
    try {
        const stored = localStorage.getItem('airisdrop_api_base');
        if (stored) return stored.replace(/\/+$/, '');
    } catch (_) {}
    return window.location.origin;
}

// Hand Tracking State
const HandTrackingState = {
    hands: null,
    camera: null,
    canvas: null,
    ctx: null,
    isDetecting: false,
    currentGesture: null,
    landmarks: null,
    handedness: null,
    enrollmentMode: false,
    enrollmentStep: 0,
    holdFrames: 0,
    lastHoldGesture: null,
    enrolledLandmarks: {
        openHand: null,
        closedFist: null
    },
    _watchdogTimer: null,
    _watchdogStartTime: null
};

// PERF: 5-second watchdog timeout function (detects stalled hand detection)
function startWatchdog() {
    if (HandTrackingState._watchdogTimer) clearTimeout(HandTrackingState._watchdogTimer);
    HandTrackingState._watchdogStartTime = Date.now();
    const WATCHDOG_MS = 5000; // 5 seconds
    HandTrackingState._watchdogTimer = setTimeout(() => {
        if (HandTrackingState.isDetecting && !HandTrackingState.landmarks) {
            const msg = 'No hand detected for 5s. Try: better lighting, move closer, or switch to Image Upload.';
            console.warn('[HandTracking] Watchdog timeout:', msg);
            if (typeof window.showToast === 'function') {
                window.showToast(msg, 'warning', 6000);
            }
            updateBioGestureLabel('TIMEOUT � Improve lighting or switch mode');
        }
    }, WATCHDOG_MS);
}

function clearWatchdog() {
    if (HandTrackingState._watchdogTimer) {
        clearTimeout(HandTrackingState._watchdogTimer);
        HandTrackingState._watchdogTimer = null;
    }
}

function resetWatchdog() {
    // Reset on successful detection (hand found)
    clearWatchdog();
    startWatchdog();
}

const HOLD_FRAMES_REQUIRED = 6;

// MediaPipe Hands configuration
const HANDS_CONFIG = {
    locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`,
    selfieMode: true,
    maxNumHands: 1,
    modelComplexity: 0,
    minDetectionConfidence: 0.5,
    minTrackingConfidence: 0.5
};

// Gesture definitions
const GESTURES = {
    OPEN_HAND: 'open_hand',
    CLOSED_FIST: 'closed_fist',
    POINTING: 'pointing',
    PEACE: 'peace',
    THUMBS_UP: 'thumbs_up'
};

// Initialize hand tracking
async function initHandTracking(canvasElement) {
    if (!canvasElement) {
        console.error('Canvas element required for hand tracking');
        return false;
    }
    
    HandTrackingState.canvas = canvasElement;
    HandTrackingState.ctx = canvasElement.getContext('2d');
    
    // Load MediaPipe Hands (resilient: retries + CDN fallback + timeout)
    if (typeof Hands === 'undefined') {
        await loadMediaPipeHands();
    }

    // MEDIAPIPE RESILIENCE: a CDN/constructor failure must never leave the UI
    // silently hanging on "DETECTING…". Wrap the graph construction and surface
    // a user-visible error state instead of throwing into an unhandled rejection.
    try {
        HandTrackingState.hands = new Hands(HANDS_CONFIG);
    } catch (handsErr) {
        console.error('[HandTracking] MediaPipe Hands construction failed:', handsErr.message);
        updateBioGestureLabel('HAND TRACKING UNAVAILABLE — Reload page', false);
        if (typeof window.showToast === 'function') {
            window.showToast('Hand tracking failed to load. Please reload the page and retry.', 'error', 8000);
        }
        return false;
    }
    
    HandTrackingState.hands.setOptions({
        ...HANDS_CONFIG,
        selfieMode: true
    });
    
    HandTrackingState.hands.onResults(onHandResults);
    
    console.log('MediaPipe Hands initialized');
    return true;
}

function loadMediaPipeHands() {
    // RESILIENT LOADER (CDN failure must never silently hang registration):
    //   - two CDN origins (primary jsDelivr, fallback unpkg)
    //   - up to 2 attempts per origin
    //   - 15s hard timeout per attempt
    //   - rejects with a human-readable reason callers already surface as toast/label
    const SOURCES = [
        'https://cdn.jsdelivr.net/npm/@mediapipe/hands/hands.js',
        'https://unpkg.com/@mediapipe/hands/hands.js',
    ];
    const ATTEMPTS_PER_SOURCE = 2;
    const TIMEOUT_MS = 15000;

    return new Promise((resolve, reject) => {
        if (typeof Hands !== 'undefined') { resolve(); return; }

        let srcIdx = 0, attempt = 0;

        const tryLoad = () => {
            if (srcIdx >= SOURCES.length) {
                reject(new Error('MediaPipe failed to load from all CDN sources'));
                return;
            }
            const src = SOURCES[srcIdx];
            const script = document.createElement('script');
            script.src = src;
            script.crossOrigin = 'anonymous';

            const timer = setTimeout(() => {
                script.onload = script.onerror = null;
                script.remove();
                advance(`timeout loading ${src}`);
            }, TIMEOUT_MS);

            const advance = (why) => {
                clearTimeout(timer);
                attempt += 1;
                if (attempt >= ATTEMPTS_PER_SOURCE) { attempt = 0; srcIdx += 1; }
                tryLoad();
            };

            script.onload = () => {
                clearTimeout(timer);
                if (typeof Hands !== 'undefined') resolve();
                else advance(`loaded ${src} but Hands undefined`);
            };
            script.onerror = () => advance(`network error loading ${src}`);

            document.head.appendChild(script);
        };

        tryLoad();
    });
}

// Start camera and detection
async function startHandDetection(videoElement, options = {}) {
    HandTrackingState._videoElement = videoElement;
    if (!HandTrackingState.hands) {
        await initHandTracking(options.canvas);
    }

    // BUG-CAMERA FIX: wrap Camera construction + start() in try/catch.
    // If Camera is undefined (camera_utils.js not yet loaded), or camera.start()
    // rejects (mic/camera permission denied, no webcam), the exception previously
    // propagated as an unhandled rejection with no user-visible message.
    // Now: show a toast, emit a recoverable error, and return false so callers
    // can branch to a fallback UI rather than hanging in a loading state.
    try {
      if (typeof Camera !== 'undefined') {
        HandTrackingState.camera = new Camera(videoElement, {
            onFrame: async () => {
                if (HandTrackingState.isDetecting && HandTrackingState.hands) {
                    try {
                        await HandTrackingState.hands.send({ image: videoElement });
                    } catch (frameErr) {
                        if (!HandTrackingState._frameSendErrorLogged) {
                            console.warn('[HandTracking] hands.send() error (suppressing repeats):', frameErr.message);
                            HandTrackingState._frameSendErrorLogged = true;
                        }
                    }
                }
            },
            width: options.width || 640,
            height: options.height || 480
        });

        await HandTrackingState.camera.start();
      } else if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        // Fallback when MediaPipe camera_utils.js is not loaded (e.g. receiver.html)
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: options.width || 640, height: options.height || 480 },
          audio: false,
        });
        if (typeof stream.getAudioTracks === 'function') {
          stream.getAudioTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
        }
        videoElement.srcObject = stream;
        await videoElement.play().catch(() => {});
        let rafId = null;
        let running = true;
        const pumpFrame = async () => {
          if (!running) return;
          if (HandTrackingState.isDetecting && HandTrackingState.hands && videoElement.readyState >= 2) {
            try {
              await HandTrackingState.hands.send({ image: videoElement });
            } catch (frameErr) {
              if (!HandTrackingState._frameSendErrorLogged) {
                console.warn('[HandTracking] fallback hands.send() error (suppressing repeats):', frameErr.message);
                HandTrackingState._frameSendErrorLogged = true;
              }
            }
          }
          if (running) rafId = requestAnimationFrame(pumpFrame);
        };
        rafId = requestAnimationFrame(pumpFrame);
        HandTrackingState.camera = {
          stop: () => {
            running = false;
            if (rafId) cancelAnimationFrame(rafId);
            stream.getTracks().forEach(t => t.stop());
          }
        };
      } else {
        throw new Error('Camera API unavailable');
      }
      HandTrackingState._frameSendErrorLogged = false; // reset on successful start
      HandTrackingState.isDetecting = true;

    } catch (cameraErr) {
      const isDenied   = cameraErr.name === 'NotAllowedError' || cameraErr.name === 'PermissionDeniedError';
      const isNotFound = cameraErr.name === 'NotFoundError';
      const msg = isDenied
        ? 'Camera permission denied — hand registration requires camera access.'
        : isNotFound
          ? 'No camera found — please connect a webcam.'
          : `Camera error: ${cameraErr.message}`;

      console.error('[HandTracking] startHandDetection failed:', cameraErr.message);
      if (typeof window.showToast === 'function') window.showToast(msg, 'error', 8000);
      else console.error('[HandTracking]', msg);

      HandTrackingState.isDetecting = false;
      HandTrackingState.camera = null;
      return false;
    }
    console.log('Hand detection started');
    return true;
}

function stopHandDetection() {
  if (HandTrackingState.camera) {
    HandTrackingState.camera.stop();
    // BUG-004 FIX: MediaPipe Camera.stop() only stops the frame loop — it does NOT
    // release the underlying getUserMedia stream. We must explicitly stop all tracks
    // on the video element's srcObject to turn off the OS camera indicator.
    const videoEl = HandTrackingState._videoElement;
    if (videoEl && videoEl.srcObject) {
      videoEl.srcObject.getTracks().forEach(t => t.stop());
      videoEl.srcObject = null;
    }
    HandTrackingState.camera = null;
  }
  HandTrackingState.isDetecting = false;
  HandTrackingState.currentGesture = null;
  HandTrackingState.landmarks = null;

  console.log('Hand detection stopped');
}

// BUG-004 FIX: Attach beforeunload / pagehide guards so the camera is always
// released even when the user navigates away without calling stopHandDetection().
window.addEventListener('beforeunload', () => stopHandDetection(), { once: true });
window.addEventListener('pagehide',     () => stopHandDetection(), { once: true });

function updateBioGestureLabel(text, isLocked = false) {
    const el = document.getElementById('bio-gesture-label');
    if (!el) return;
    el.textContent = text;
    if (isLocked) {
        el.classList.add('border-[#00FF88]', 'text-[#00FF88]');
    } else {
        el.classList.remove('border-[#00FF88]', 'text-[#00FF88]');
    }
}

// Process hand detection results
function onHandResults(results) {
    if (!HandTrackingState.ctx || !HandTrackingState.canvas) return;
    
    const ctx = HandTrackingState.ctx;
    const canvas = HandTrackingState.canvas;
    const videoEl = HandTrackingState._videoElement;
    if (videoEl && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        if (canvas.width !== videoEl.videoWidth || canvas.height !== videoEl.videoHeight) {
            canvas.width = videoEl.videoWidth;
            canvas.height = videoEl.videoHeight;
        }
    }
    
    // Clear canvas
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    
    // Draw video frame (mirrored for selfie mode)
    ctx.save();
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(results.image, 0, 0, canvas.width, canvas.height);
    ctx.restore();

    // ── ENROLLMENT FRAMING RETICLE ──────────────────────────────────────────
    // During biometric registration, draw corner brackets + a center guide so
    // the user knows exactly where to hold their hand ("framing guide").
    if (HandTrackingState.enrollmentMode) {
        const m = Math.round(Math.min(canvas.width, canvas.height) * 0.10); // inset margin
        const L = Math.round(Math.min(canvas.width, canvas.height) * 0.12); // bracket arm length
        ctx.save();
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.85)';
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        // Four corner brackets
        [[m, m, 1, 1], [canvas.width - m, m, -1, 1],
         [m, canvas.height - m, 1, -1], [canvas.width - m, canvas.height - m, -1, -1]]
            .forEach(([x, y, sx, sy]) => {
                ctx.beginPath();
                ctx.moveTo(x, y + sy * L); ctx.lineTo(x, y); ctx.lineTo(x + sx * L, y);
                ctx.stroke();
            });
        // Dashed center hint box (target zone)
        ctx.setLineDash([8, 10]);
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.45)';
        ctx.lineWidth = 2;
        const bw = canvas.width  - m * 2.6;
        const bh = canvas.height - m * 2.6;
        ctx.strokeRect((canvas.width - bw) / 2, (canvas.height - bh) / 2, bw, bh);
        ctx.restore();
    }

    // ── HAND-VISIBILITY & CAMERA QUALITY TELEMETRY (Scope 2) ───────────────
    const detectedLandmarks = (results.multiHandLandmarks && results.multiHandLandmarks.length > 0)
        ? results.multiHandLandmarks[0]
        : null;
    const confidenceScore = results.multiHandedness?.[0]?.score ?? (detectedLandmarks ? 0.85 : 0);
    HandTrackingState._detStreak = detectedLandmarks ? (HandTrackingState._detStreak || 0) + 1 : 0;

    let frameImageData = null;
    try {
        if (ctx && canvas && canvas.width > 0 && canvas.height > 0) {
            frameImageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        }
    } catch (_) {}

    const quality = evaluateCameraQuality(
        frameImageData,
        detectedLandmarks,
        HandTrackingState._prevQualityLandmarks || null,
        confidenceScore
    );
    frameImageData = null; // Discard raw frame pixel buffer immediately after feature extraction
    quality.streak = HandTrackingState._detStreak;
    quality.stable = HandTrackingState._detStreak >= 3 && quality.jitter <= 0.045;
    quality.handedness = HandTrackingState.handedness || results.multiHandedness?.[0]?.label || null;
    quality.enrollmentMode = !!HandTrackingState.enrollmentMode;
    HandTrackingState._prevQualityLandmarks = detectedLandmarks;
    HandTrackingState._lastQuality = quality;
    if (detectedLandmarks) {
        _recordLivenessSample(detectedLandmarks);
    }

    try {
        window.dispatchEvent(new CustomEvent('handQuality', { detail: quality }));
    } catch (_) { /* telemetry only */ }
    
    if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
        const landmarks = results.multiHandLandmarks[0];
        HandTrackingState.landmarks = landmarks;
        
        if (results.multiHandedness && results.multiHandedness[0]) {
            HandTrackingState.handedness = results.multiHandedness[0].label; // 'Left' or 'Right'
            updateHandednessBadge(HandTrackingState.handedness);
        }
        
        // Draw landmarks, connections, and scan sweep
        drawLandmarks(landmarks);
        drawConnections(landmarks);
        
        // Classify gesture
        const gesture = classifyGesture(landmarks);
        HandTrackingState.currentGesture = gesture;
        
        // Draw gesture label on canvas
        drawGestureLabel(gesture);

        // Update DOM status pill immediately so UI never stays stuck on DETECTING...
        if (!HandTrackingState.enrollmentMode) {
            const nameMap = {
                [GESTURES.OPEN_HAND]: 'GESTURE: OPEN HAND ✋',
                [GESTURES.CLOSED_FIST]: 'GESTURE: CLOSED FIST ✊',
                [GESTURES.POINTING]: 'GESTURE: POINTING ☝️',
                [GESTURES.PEACE]: 'GESTURE: PEACE ✌️',
                [GESTURES.THUMBS_UP]: 'GESTURE: THUMBS UP 👍'
            };
            updateBioGestureLabel(nameMap[gesture] || 'HAND DETECTED — Adjust Pose');
        }
        
        // Handle enrollment mode
        if (HandTrackingState.enrollmentMode) {
            handleEnrollment(gesture, landmarks);
        }
        
        // DEADFALL R-07 FIX: Production hold-frame gate (separate from enrollment counter).
        // Before this fix, handGesture dispatched on every camera frame, allowing a single
        // jitter frame to trigger GRAB or UNGRAB.  Now we require HOLD_FRAMES_REQUIRED (6)
        // consecutive frames of the same gesture before dispatching.  The gate is completely
        // separate from handleEnrollment's internal holdFrames counter — enrollment flow is
        // unchanged.  When the gesture changes or disappears the counter resets to 0.
        if (!HandTrackingState.enrollmentMode) {
            if (HandTrackingState._prodLastGesture === gesture) {
                HandTrackingState._prodHoldFrames = (HandTrackingState._prodHoldFrames || 0) + 1;
            } else {
                HandTrackingState._prodHoldFrames = 1;
                HandTrackingState._prodLastGesture = gesture;
            }

            if (HandTrackingState._prodHoldFrames >= HOLD_FRAMES_REQUIRED) {
                if (gesture === GESTURES.CLOSED_FIST && HandTrackingState._lastQuality && !HandTrackingState._lastQuality.okForGrab) {
                    updateBioGestureLabel(HandTrackingState._lastQuality.guidance || 'Adjust hand framing & lighting');
                }
                HandTrackingState._prodHoldFrames = 0;
                HandTrackingState._prodLastGesture = null;
                window.dispatchEvent(new CustomEvent('handGesture', { detail: { gesture, landmarks, handedness: HandTrackingState.handedness, confidence: results.multiHandedness?.[0]?.score || 0, quality: HandTrackingState._lastQuality || null, livenessMeta: HandTrackingState._livenessMeta || null } }));
            }
        } else {
            // In enrollment mode dispatch every frame so the enrollment UI stays responsive
            window.dispatchEvent(new CustomEvent('handGesture', {
                detail: { gesture, landmarks, handedness: HandTrackingState.handedness, confidence: results.multiHandedness?.[0]?.score || 0 }
            }));
        }
    } else {
        HandTrackingState.landmarks = null;
        HandTrackingState.currentGesture = null;
        HandTrackingState.handedness = null;
        HandTrackingState.holdFrames = 0;
        HandTrackingState.lastHoldGesture = null;
        HandTrackingState._prodHoldFrames = 0;   // R-07 FIX: reset production gate
        HandTrackingState._prodLastGesture = null;
        updateHandednessBadge(null);
        if (HandTrackingState.enrollmentMode) {
            updateBioGestureLabel(
                HandTrackingState.enrollmentStep === 0
                    ? 'NO HAND IN VIEW — Show OPEN PALM ✋'
                    : 'OPEN HAND ✓ — Show CLOSED FIST ✊'
            );
        } else {
            updateBioGestureLabel('NO HAND DETECTED');
        }
    }
}

// CULPRIT 2 FIX: Update handedness badge display (LEFT/RIGHT HAND DETECTED)
function updateHandednessBadge(handedness) {
    const badge = document.getElementById('handedness-badge');
    const label = document.getElementById('handedness-label');
    
    if (handedness && badge && label) {
        // Capitalize: 'Left' → 'LEFT HAND', 'Right' → 'RIGHT HAND'
        const displayText = `${handedness.toUpperCase()} HAND`;
        label.textContent = displayText;
        badge.classList.remove('hidden');
    } else if (badge) {
        badge.classList.add('hidden');
    }
}

// Draw hand landmarks
function drawLandmarks(landmarks) {
    const ctx = HandTrackingState.ctx;
    const canvas = HandTrackingState.canvas;
    
    ctx.fillStyle = '#00F0FF';
    ctx.strokeStyle = '#00F0FF';
    ctx.lineWidth = 2;
    
    landmarks.forEach((landmark, index) => {
        const x = (1 - landmark.x) * canvas.width; // Mirror for selfie
        const y = landmark.y * canvas.height;
        
        // Draw landmark point
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, 2 * Math.PI);
        ctx.fill();
        
        // Draw landmark index
        ctx.font = '10px monospace';
        ctx.fillStyle = '#DEB7FF';
        ctx.fillText(index.toString(), x + 6, y - 6);
    });
}

// Draw hand connections (skeleton)
function drawConnections(landmarks) {
    const ctx = HandTrackingState.ctx;
    const canvas = HandTrackingState.canvas;
    
    const connections = [
        // Thumb
        [0, 1], [1, 2], [2, 3], [3, 4],
        // Index finger
        [0, 5], [5, 6], [6, 7], [7, 8],
        // Middle finger
        [9, 10], [10, 11], [11, 12],
        // Ring finger
        [13, 14], [14, 15], [15, 16],
        // Pinky
        [17, 18], [18, 19], [19, 20],
        // Palm connections
        [0, 5], [5, 9], [9, 13], [13, 17], [0, 17]
    ];
    
    ctx.strokeStyle = '#00F0FF';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    
    connections.forEach(([start, end]) => {
        if (landmarks[start] && landmarks[end]) {
            const x1 = (1 - landmarks[start].x) * canvas.width;
            const y1 = landmarks[start].y * canvas.height;
            const x2 = (1 - landmarks[end].x) * canvas.width;
            const y2 = landmarks[end].y * canvas.height;
            
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
        }
    });
}

// Draw gesture label
function drawGestureLabel(gesture) {
    const ctx = HandTrackingState.ctx;
    const canvas = HandTrackingState.canvas;
    
    const labels = {
        [GESTURES.OPEN_HAND]: 'OPEN HAND ✋',
        [GESTURES.CLOSED_FIST]: 'CLOSED FIST ✊',
        [GESTURES.POINTING]: 'POINTING ☝️',
        [GESTURES.PEACE]: 'PEACE ✌️',
        [GESTURES.THUMBS_UP]: 'THUMBS UP 👍',
        null: 'NO HAND DETECTED'
    };
    
    const label = labels[gesture] || 'UNKNOWN';
    const color = gesture ? '#00FF88' : '#FF6584';
    
    ctx.font = 'bold 20px Outfit';
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.fillText(label, canvas.width / 2, 40);
    
    // Draw confidence bar
    if (gesture) {
        ctx.fillStyle = 'rgba(0, 240, 255, 0.2)';
        ctx.fillRect(50, 50, canvas.width - 100, 8);
        ctx.fillStyle = '#00F0FF';
        ctx.fillRect(50, 50, (canvas.width - 100) * 0.8, 8); // placeholder confidence
    }
}

// Classify hand gesture from landmarks (unified with HandGestureFSM when loaded)
function classifyGesture(landmarks) {
    if (typeof window !== 'undefined' && typeof window.HandGestureFSM === 'function') {
        if (!HandTrackingState._fsm) {
            HandTrackingState._fsm = new window.HandGestureFSM(null, { minHoldFrames: 1 });
        }
        HandTrackingState._fsm.processLandmarks(landmarks, { handedness: HandTrackingState.handedness });
        if (HandTrackingState._fsm.currentState === 'OPEN_PALM') return GESTURES.OPEN_HAND;
        if (HandTrackingState._fsm.currentState === 'CLOSED_FIST') return GESTURES.CLOSED_FIST;
    }

    // Calculate finger extension states (secondary gestures + fallback)
    const fingers = {
        thumb: isFingerExtended(landmarks, [0, 1, 2, 3, 4]),
        index: isFingerExtended(landmarks, [0, 5, 6, 7, 8]),
        middle: isFingerExtended(landmarks, [0, 9, 10, 11, 12]),
        ring: isFingerExtended(landmarks, [0, 13, 14, 15, 16]),
        pinky: isFingerExtended(landmarks, [0, 17, 18, 19, 20])
    };
    
    const extendedCount = Object.values(fingers).filter(f => f).length;
    
    // Open hand: all fingers extended
    if (extendedCount >= 4) {
        return GESTURES.OPEN_HAND;
    }
    
    // Closed fist: no fingers extended (or just thumb)
    if (extendedCount <= 1) {
        return GESTURES.CLOSED_FIST;
    }
    
    // Pointing: only index extended
    if (fingers.index && !fingers.middle && !fingers.ring && !fingers.pinky) {
        return GESTURES.POINTING;
    }
    
    // Peace: index and middle extended
    if (fingers.index && fingers.middle && !fingers.ring && !fingers.pinky) {
        return GESTURES.PEACE;
    }
    
    // Thumbs up: only thumb extended
    if (fingers.thumb && !fingers.index && !fingers.middle && !fingers.ring && !fingers.pinky) {
        return GESTURES.THUMBS_UP;
    }
    
    return null;
}

function isFingerExtended(landmarks, indices) {
    if (!landmarks || !landmarks[0] || !landmarks[indices[1]] || !landmarks[indices[3]] || !landmarks[indices[4]]) {
        return false;
    }

    const wrist = landmarks[0];
    const mcp   = landmarks[indices[1]];
    const pip   = landmarks[indices[3]];
    const tip   = landmarks[indices[4]];

    if (indices[0] === 0 && indices[1] === 1) {
        return distance(tip, wrist) > distance(pip, wrist) * 1.12;
    }

    return (
        distance(tip, wrist) > distance(pip, wrist) * 1.06 &&
        distance(tip, wrist) > distance(mcp, wrist) * 1.15
    );
}

function distance(a, b) {
    return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2);
}

// ── PART 1A-1: Scale-Invariant 21-Point Normalization ──────────────────────────
// Normalize all 21 MediaPipe landmarks relative to wrist (landmark[0]) and palm
// reference distance (landmark[0] → landmark[9]) so detection accuracy holds
// across laptop webcams and mobile rear cameras at different distances.
//
// INPUT: landmarks = [{ x, y, z }, ...] (21 points from MediaPipe Hands)
// OUTPUT: normalized = [{ x, y, z }, ...] (scale-invariant, wrist-centered)
//
// ALGORITHM:
// 1. Extract wrist position (landmark[0]) as origin
// 2. Calculate palm scale = distance(wrist, middle_mcp[9])
// 3. For each landmark: subtract wrist, divide by palm scale
// 4. Result: normalized coordinates bounded ~[-1, 1] regardless of hand distance
function normalizeHandLandmarks(landmarks) {
    if (!landmarks || landmarks.length < 21) {
        console.warn('normalizeHandLandmarks: invalid landmark array');
        return landmarks; // Graceful fallback
    }

    try {
        // Wrist position (landmark 0)
        const wrist = landmarks[0];
        if (!wrist || wrist.x === undefined || wrist.y === undefined) {
            return landmarks; // Fallback if wrist invalid
        }

        // Palm scale: distance from wrist (0) to middle MCP (9)
        const middleMcp = landmarks[9];
        if (!middleMcp || middleMcp.x === undefined || middleMcp.y === undefined) {
            return landmarks; // Fallback if middle MCP invalid
        }

        const palmScale = distance(wrist, middleMcp);
        if (palmScale < 0.001) {
            // Avoid division by zero; hand too close or tracking failed
            return landmarks;
        }

        // Normalize: translate to wrist origin, scale by palm distance
        const normalized = landmarks.map(landmark => {
            if (!landmark || landmark.x === undefined || landmark.y === undefined) {
                return landmark; // Preserve invalid landmarks as-is
            }

            return {
                x: (landmark.x - wrist.x) / palmScale,
                y: (landmark.y - wrist.y) / palmScale,
                z: ((landmark.z || 0) - (wrist.z || 0)) / palmScale, // Depth also normalized
                visibility: landmark.visibility || 1.0
            };
        });

        return normalized;
    } catch (err) {
        console.error('normalizeHandLandmarks error:', err.message);
        return landmarks; // Fallback on any error
    }
}

// Enrollment handling
function startEnrollment() {
    HandTrackingState.enrollmentMode = true;
    HandTrackingState.enrollmentStep = 0;
    HandTrackingState.holdFrames = 0;
    HandTrackingState.lastHoldGesture = null;
    HandTrackingState.enrolledLandmarks = { openHand: null, closedFist: null };
    updateBioGestureLabel('STEP 1: Show OPEN PALM ✋');
    console.log('Biometric enrollment started - Step 1: Open Hand');
}

function handleEnrollment(gesture, landmarks) {
    const expected = HandTrackingState.enrollmentStep === 0 ? GESTURES.OPEN_HAND : GESTURES.CLOSED_FIST;

    if (gesture !== expected) {
        HandTrackingState.holdFrames = 0;
        HandTrackingState.lastHoldGesture = null;
        if (HandTrackingState.enrollmentStep === 0) {
            updateBioGestureLabel('STEP 1: Hold OPEN PALM steady ✋');
        } else {
            updateBioGestureLabel('OPEN HAND ✓ — Now hold CLOSED FIST ✊');
        }
        return;
    }

    HandTrackingState.holdFrames = (HandTrackingState.lastHoldGesture === expected ? HandTrackingState.holdFrames : 0) + 1;
    HandTrackingState.lastHoldGesture = expected;
    const pct = Math.min(100, Math.round((HandTrackingState.holdFrames / HOLD_FRAMES_REQUIRED) * 100));

    if (HandTrackingState.enrollmentStep === 0) {
        updateBioGestureLabel(`SCANNING OPEN PALM… ${pct}%`);
        if (HandTrackingState.holdFrames >= HOLD_FRAMES_REQUIRED) {
            HandTrackingState.enrolledLandmarks.openHand = normalizeHandLandmarks(landmarks);
            HandTrackingState.enrollmentStep = 1;
            HandTrackingState.holdFrames = 0;
            HandTrackingState.lastHoldGesture = null;
            updateBioGestureLabel('OPEN HAND LOCKED ✓ — Now show CLOSED FIST ✊', true);
            console.log('Open hand enrolled - Step 2: Closed Fist');
            window.dispatchEvent(new CustomEvent('enrollmentStep', { detail: { step: 1, gesture: GESTURES.OPEN_HAND } }));
        }
    } else if (HandTrackingState.enrollmentStep === 1) {
        updateBioGestureLabel(`SCANNING CLOSED FIST… ${pct}%`);
        if (HandTrackingState.holdFrames >= HOLD_FRAMES_REQUIRED) {
            HandTrackingState.enrolledLandmarks.closedFist = normalizeHandLandmarks(landmarks);
            HandTrackingState.enrollmentStep = 2;
            HandTrackingState.holdFrames = 0;
            HandTrackingState.lastHoldGesture = null;
            updateBioGestureLabel('BIOMETRICS LOCKED ✓ — Saving…', true);
            console.log('Closed fist enrolled - Enrollment complete');
            window.dispatchEvent(new CustomEvent('enrollmentComplete', {
                detail: { landmarks: HandTrackingState.enrolledLandmarks }
            }));
        }
    }
}

function cancelEnrollment() {
    HandTrackingState.enrollmentMode = false;
    HandTrackingState.enrollmentStep = 0;
    HandTrackingState.enrolledLandmarks = { openHand: null, closedFist: null };
    console.log('Enrollment cancelled');
}

// BUG-005 FIX: Replace 32-bit djb2 hash with real SHA-256 via Web Crypto API.
// Old code: hash & hash → 32-bit integer → 8 hex chars → 2^31 possible values.
// Birthday collision at ~65,536 users. NOT cryptographically safe for biometrics.
// New code: SHA-256 → 256-bit → 64 hex chars → 2^256 entropy. Collision-resistant.
async function generateBiometricHash(landmarks) {
    const data = landmarks.map(l =>
        l.x.toFixed(6) + ',' + l.y.toFixed(6) + ',' + (l.z || 0).toFixed(6)
    ).join('|');

    const msgBuffer  = new TextEncoder().encode(data);
    const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
    const hashArray  = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

// Generate combined biometric hash from both enrolled gestures.
async function generateCombinedBiometricHash() {
    if (!HandTrackingState.enrolledLandmarks.openHand ||
        !HandTrackingState.enrolledLandmarks.closedFist) {
        return null;
    }

    const openHash   = await generateBiometricHash(HandTrackingState.enrolledLandmarks.openHand);
    const closedHash = await generateBiometricHash(HandTrackingState.enrolledLandmarks.closedFist);

    // Combine the two 64-char hashes by hashing them together (deterministic)
    const combined   = openHash + '|' + closedHash;
    const msgBuffer  = new TextEncoder().encode(combined);
    const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
    const hashArray  = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

// Save biometrics to backend
async function saveBiometrics() {
    // BUG-HASH FIX: wrap hash generation in try/catch — it was outside the retry
    // loop with no error handler. If crypto.subtle.digest() rejected (non-secure
    // context) or a landmark had undefined x/y (partial occlusion), the entire
    // saveBiometrics() function threw with no user-visible message.
    let hash;
    try {
        hash = await generateCombinedBiometricHash();
    } catch (hashErr) {
        const msg = `Biometric processing error: ${hashErr.message}. Please re-enrol your hand.`;
        console.error('[HandTracking] generateCombinedBiometricHash failed:', hashErr.message);
        if (typeof window.showToast === 'function') window.showToast(msg, 'error', 8000);
        else alert(msg);
        throw hashErr;
    }

    if (!hash) {
        throw new Error('No biometrics enrolled');
    }

    // ── PR3 FIX: Resolve auth token from the correct global ───────────────
    //
    // ROOT CAUSE: The old code called `Auth.getAuthToken?.()` where `Auth`
    // is never defined in this file (or anywhere on window). The optional
    // chain silently evaluates to undefined, the fallback `|| ''` produces
    // an empty string, and every request is sent as `Authorization: Bearer `
    // (empty token). verifyToken.js explicitly rejects empty tokens with 401.
    // Result: 100% of biometric saves fail silently — the UI shows success
    // but nothing is persisted.
    //
    // FIX STRATEGY (two-tier fallback):
    //   1. window.getAuthToken()  — defined by app.js; returns the current
    //      in-memory token, refreshed by onAuthStateChanged if Firebase is live.
    //   2. (sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token')) — direct storage read as
    //      a fallback for page loads where app.js hasn't fully initialised.
    //
    // If NEITHER source has a token, the user is not logged in. We surface a
    // clear, actionable error via showToast (defined in app.js) instead of
    // silently sending a request that will fail — sparing the user confusion.
    const token = window.getAuthToken?.() || (sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token')) || null;

    // Guard: halt immediately if unauthenticated — no silent 401
    if (!token) {
        const msg = 'You are not logged in. Please log in again to save your biometrics.';
        console.error('[HandTracking] saveBiometrics: no auth token found');

        // Use app.js showToast if available, otherwise fall back to alert()
        // so the user ALWAYS sees a visible message regardless of page context.
        if (typeof window.showToast === 'function') {
            window.showToast(msg, 'error', 8000);
        } else {
            alert(msg);
        }

        throw new Error('Not authenticated — biometric save aborted');
    }

    const multiPoseFrames = Array.isArray(HandTrackingState._multiPoseFrames)
      ? HandTrackingState._multiPoseFrames.slice(-5)
      : [];
    const biometricData = {
        hash,
        openHandHash:   await generateBiometricHash(HandTrackingState.enrolledLandmarks.openHand),
        closedFistHash: await generateBiometricHash(HandTrackingState.enrolledLandmarks.closedFist),
        handedness:     HandTrackingState.handedness || null,
        livenessMeta:   HandTrackingState._livenessMeta || null,
        ...(multiPoseFrames.length >= 3 ? { multiPoseFrames } : {}),
        timestamp: Date.now(),
        landmarks: {
            openHand:   HandTrackingState.enrolledLandmarks.openHand,
            closedFist: HandTrackingState.enrolledLandmarks.closedFist
        }
    };

    // MANDATE 5: Retry with exponential backoff for pool exhaustion (500 errors).
    // If ProxySQL pool drops the connection during high concurrency, retry
    // up to 3 times before falling back to localStorage for later sync.
    const MAX_RETRIES = 3;
    const BASE_DELAY  = 500; // ms

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        // CULPRIT 4 FIX: Wrap fetch in AbortController with 8s timeout to prevent infinite spinner
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000); // 8s timeout
        
        try {
          const response = await fetch(`${_getHandTrackingApiBase()}/api/user/hand-biometrics`, {
              method: 'POST',
              headers: {
                  'Content-Type':  'application/json',
                  'Authorization': `Bearer ${token}`
              },
              body: JSON.stringify(biometricData),
              signal: controller.signal  // Abort signal
          });

          clearTimeout(timeoutId); // Clear timeout on successful response

          if (response.status === 401) {
              const msg = 'Your session has expired. Please log in again to save your biometrics.';
              if (typeof window.showToast === 'function') { window.showToast(msg, 'error', 8000); }
              else { alert(msg); }
              throw new Error('Session expired — biometric save aborted (401)');
          }

          if (response.status === 409) {
              // PART 2 FIX: Global Unique Hand Lock — hand already registered to another user
              const data = await response.json();
              const conflictMsg = data.message || 'Hand biometric already registered to another user';
              const handSuggestion = data.handDetected 
                ? ` Try registering your ${data.handDetected === 'RIGHT' ? 'LEFT' : 'RIGHT'} HAND instead.`
                : '';
              const fullMsg = `⚠️ ${conflictMsg}${handSuggestion}`;
              
              if (typeof window.showToast === 'function') { 
                window.showToast(fullMsg, 'error', 10000); 
              } else { 
                alert(fullMsg); 
              }
              
              console.warn('[HandTracking] Biometric conflict detected:', {
                conflictUserId: data.conflictUserId,
                similarity: data.similarity,
                handDetected: data.handDetected,
              });
              
              throw new Error(`Hand conflict: user ${data.conflictUserId} (${data.similarity}% similarity)`);
          }

          if (response.status === 429) {
              window.showToast?.('Too many requests — please wait', 'warning', 6000);
              throw new Error('Rate limited (429)');
          }

          if (response.status >= 500 && attempt < MAX_RETRIES) {
              const delay = BASE_DELAY * Math.pow(2, attempt);
              console.warn(`[HandTracking] Biometric save retry ${attempt + 1}/${MAX_RETRIES} in ${delay}ms`);
              window.showToast?.(`Save retrying… (${attempt + 1}/${MAX_RETRIES})`, 'info', 2000);
              await new Promise(r => setTimeout(r, delay));
              continue;
          }

          const data = await response.json();

          if (data.success) {
              HandTrackingState.enrollmentMode = false;
              HandTrackingState.enrollmentStep = 0;
              // Persist Unique Biometric ID (AIR_HAND_...) for Sender/Receiver verification
              const uniqueId = `AIR_HAND_${hash.slice(0, 12).toUpperCase()}`;
              sessionStorage.setItem('airisdrop_biometric_id', uniqueId);
              localStorage.setItem('airisdrop_biometric_id', uniqueId);
              sessionStorage.setItem('airisdrop_biometric_registered', 'true');
              if (data.handedness || HandTrackingState.handedness) {
                sessionStorage.setItem('airisdrop_biometric_handedness', data.handedness || HandTrackingState.handedness);
              }
              // MANDATE 5: Persist gesture count to localStorage for offline badge display
              const count = parseInt(localStorage.getItem('airis_gestures') || '0') + 1;
              localStorage.setItem('airis_gestures', String(count));
              if (typeof window.showToast === 'function') {
                  window.showToast(`Biometrics enrolled (${uniqueId})! ✓`, 'success', 5000);
              }
              return { ...data, uniqueId, fullHash: hash };
          }

          throw new Error(data.message || 'Failed to save biometrics');

        } catch (fetchError) {
          clearTimeout(timeoutId); // Always clear timeout on error
          
          // Handle AbortController timeout specifically
          if (fetchError.name === 'AbortError') {
              console.error('[HandTracking] Biometric save timeout (8s) — fetch aborted');
              window.showToast?.('Save request timed out (8s). Please try again.', 'error', 6000);
              throw new Error('Request timeout (8s AbortController)');
          }
          
          throw fetchError;
        }

      } catch (error) {
        // Non-retryable errors (401, 429, timeout) should not retry
        if (error.message.includes('401') || error.message.includes('429') || error.message.includes('timeout')) throw error;

        if (attempt === MAX_RETRIES) {
            // MANDATE 5: Final fallback — save to localStorage for later sync
            localStorage.setItem('airis_pending_biometrics', JSON.stringify(biometricData));
            window.showToast?.(
                'Biometrics saved locally — will sync when connection improves',
                'warning', 8000
            );
            console.error('[HandTracking] Biometric save exhausted retries:', error.message);
            throw error;
        }
        // Retryable errors continue the loop
      }
    }
}

// Verify gesture against enrolled biometrics
function verifyGesture(gesture, landmarks) {
    if (!HandTrackingState.enrolledLandmarks.openHand || 
        !HandTrackingState.enrolledLandmarks.closedFist) {
        return { match: false, reason: 'No biometrics enrolled' };
    }
    
    const enrolled = gesture === GESTURES.OPEN_HAND 
        ? HandTrackingState.enrolledLandmarks.openHand 
        : HandTrackingState.enrolledLandmarks.closedFist;
    
    if (!enrolled) {
        return { match: false, reason: `No enrolled data for ${gesture}` };
    }
    
    // Calculate similarity between current and enrolled landmarks
    const similarity = calculateLandmarkSimilarity(landmarks, enrolled);
    
    return {
        match: similarity > 0.85, // 85% threshold
        similarity,
        gesture
    };
}

function calculateLandmarkSimilarity(current, enrolled) {
    if (!current || !enrolled || current.length !== enrolled.length) return 0;
    
    let totalDistance = 0;
    let maxPossibleDistance = 0;
    
    for (let i = 0; i < current.length; i++) {
        const dist = distance(current[i], enrolled[i]);
        totalDistance += dist;
        maxPossibleDistance += Math.sqrt(3); // Max distance in normalized coords
    }
    
    const avgDistance = totalDistance / current.length;
    const maxAvgDistance = maxPossibleDistance / current.length;
    
    return 1 - (avgDistance / maxAvgDistance);
}

function _recordLivenessSample(landmarks) {
    if (!Array.isArray(landmarks) || landmarks.length !== 21) return;
    const prev = HandTrackingState._lastLivenessLandmarks;
    const meta = HandTrackingState._livenessMeta || { frameCount: 0, temporalDelta: 0, zVariance: 0 };
    meta.frameCount += 1;
    if (prev && prev.length === 21) {
        let deltaSum = 0;
        for (let i = 0; i < 21; i++) {
            deltaSum += Math.abs((landmarks[i].x || 0) - (prev[i].x || 0)) + Math.abs((landmarks[i].y || 0) - (prev[i].y || 0));
        }
        meta.temporalDelta = Math.max(meta.temporalDelta, deltaSum / 21);
    }
    const zVals = landmarks.map((l) => l.z || 0);
    const zMean = zVals.reduce((a, b) => a + b, 0) / 21;
    const zVar = zVals.reduce((s, z) => s + (z - zMean) ** 2, 0) / 21;
    meta.zVariance = Math.max(meta.zVariance, zVar);
    HandTrackingState._lastLivenessLandmarks = landmarks.map((l) => ({ x: l.x, y: l.y, z: l.z || 0 }));
    HandTrackingState._livenessMeta = meta;
    if (gesture === 'open_hand' && Array.isArray(landmarks) && landmarks.length === 21) {
        if (!Array.isArray(HandTrackingState._multiPoseFrames)) HandTrackingState._multiPoseFrames = [];
        HandTrackingState._multiPoseFrames.push(landmarks.map((p) => ({ x: p.x, y: p.y, z: p.z || 0 })));
        if (HandTrackingState._multiPoseFrames.length > 5) HandTrackingState._multiPoseFrames.shift();
    }
}

// Get current state
function getState() {
    return {
        isDetecting: HandTrackingState.isDetecting,
        currentGesture: HandTrackingState.currentGesture,
        hasLandmarks: !!HandTrackingState.landmarks,
        landmarks: HandTrackingState.landmarks || null,   // DEADFALL R-06 FIX: expose array
        handedness: HandTrackingState.handedness || null,
        livenessMeta: HandTrackingState._livenessMeta || null,
        enrollmentMode: HandTrackingState.enrollmentMode,
        enrollmentStep: HandTrackingState.enrollmentStep,
        enrolled: !!HandTrackingState.enrolledLandmarks.openHand && 
                  !!HandTrackingState.enrolledLandmarks.closedFist
    };
}

// Export
function setEnrolledLandmarks(openHand, closedFist) {
    if (openHand) HandTrackingState.enrolledLandmarks.openHand = openHand;
    if (closedFist) HandTrackingState.enrolledLandmarks.closedFist = closedFist;
}

/**
 * Scope 2: Deterministic real-time camera quality diagnostics.
 * Evaluates exposure (dark/glare), sharpness (blur), landmark jitter, framing, and confidence.
 */
function evaluateCameraQuality(imageData, landmarks, prevLandmarks, confidence = 0) {
    let meanLuma = 128;
    let sharpness = 20;
    let exposure = 'ok';

    if (imageData && imageData.data && imageData.width > 4 && imageData.height > 4) {
        const d = imageData.data;
        const w = imageData.width;
        const h = imageData.height;
        const stepX = Math.max(1, Math.floor(w / 32));
        const stepY = Math.max(1, Math.floor(h / 24));
        let lumaSum = 0;
        let gradSum = 0;
        let count = 0;
        let prevRowLuma = null;

        for (let y = 0; y < h; y += stepY) {
            let prevLuma = null;
            for (let x = 0; x < w; x += stepX) {
                const idx = (y * w + x) * 4;
                const luma = 0.299 * d[idx] + 0.587 * d[idx + 1] + 0.114 * d[idx + 2];
                lumaSum += luma;
                if (prevLuma !== null) gradSum += Math.abs(luma - prevLuma);
                if (prevRowLuma !== null) gradSum += Math.abs(luma - prevRowLuma) * 0.5;
                prevLuma = luma;
                prevRowLuma = luma;
                count++;
            }
        }
        if (count > 0) {
            meanLuma = lumaSum / count;
            sharpness = gradSum / count;
        }
        if (meanLuma < 50) exposure = 'underexposed';
        else if (meanLuma > 215) exposure = 'overexposed';
    }

    const blurry = sharpness < 8;
    let jitter = 0;
    if (Array.isArray(landmarks) && landmarks.length >= 21 && Array.isArray(prevLandmarks) && prevLandmarks.length >= 21) {
        const dx = (landmarks[0].x || 0) - (prevLandmarks[0].x || 0);
        const dy = (landmarks[0].y || 0) - (prevLandmarks[0].y || 0);
        jitter = Math.sqrt(dx * dx + dy * dy);
    }
    const highJitter = jitter > 0.045;

    let framing = 'none';
    if (Array.isArray(landmarks) && landmarks.length >= 21) {
        let minX = 1, maxX = 0, minY = 1, maxY = 0;
        for (const lm of landmarks) {
            if (lm.x < minX) minX = lm.x;
            if (lm.x > maxX) maxX = lm.x;
            if (lm.y < minY) minY = lm.y;
            if (lm.y > maxY) maxY = lm.y;
        }
        const span = Math.max(maxX - minX, maxY - minY);
        if (minX < 0.06 || maxX > 0.94 || minY < 0.06 || maxY > 0.94) {
            framing = 'out_of_frame';
        } else if (span < 0.14) {
            framing = 'too_far';
        } else {
            framing = 'ok';
        }
    }

    const detected = Array.isArray(landmarks) && landmarks.length >= 21;
    let guidance = 'Show your hand inside the frame';
    let isPositive = false;

    if (exposure === 'underexposed') {
        guidance = 'Too dark (underexposed) — move to brighter light';
    } else if (exposure === 'overexposed') {
        guidance = 'Too bright (glare) — reduce direct light';
    } else if (blurry) {
        guidance = 'Low sharpness / blurry — clean lens or hold steady';
    } else if (!detected) {
        guidance = 'No hand detected — keep hand inside frame';
    } else if (framing === 'out_of_frame') {
        guidance = 'Keep hand inside frame';
    } else if (framing === 'too_far') {
        guidance = 'Move hand closer to camera';
    } else if (highJitter) {
        guidance = 'Hand moving too fast — hold steady';
    } else if (confidence < 0.70) {
        guidance = 'Low confidence — spread fingers clearly';
    } else {
        guidance = 'Good lighting · Centered · Ready to grab';
        isPositive = true;
    }

    const okForGrab = detected && exposure === 'ok' && !blurry && framing === 'ok' && !highJitter && confidence >= 0.70;
    return {
        detected,
        exposure,
        meanLuma: Math.round(meanLuma),
        sharpness: Number(sharpness.toFixed(1)),
        jitter: Number(jitter.toFixed(4)),
        framing,
        confidence: Number(confidence.toFixed(2)),
        okForGrab,
        isPositive,
        guidance,
    };
}

window.HandTracking = {
    initHandTracking,
    startHandDetection,
    stopHandDetection,
    startEnrollment,
    cancelEnrollment,
    setEnrolledLandmarks,
    saveBiometrics,
    verifyGesture,
    generateBiometricHash,
    generateCombinedBiometricHash,
    getState,
    GESTURES,
    // NEW: Transfer Status Validation
    validateTransferStatus,
    showAlertBanner,
    dismissAlertBanner,
    evaluateCameraQuality
};

/**
 * ────────────────────────────────────────────────────────────────────────────
 * TRANSFER STATUS VALIDATION MODULE — Receiver-side checks
 * ────────────────────────────────────────────────────────────────────────────
 * 
 * When receiver performs a gesture on receiver.html, query the backend to
 * validate:
 *   (a) User's hand biometric is registered
 *   (b) Active sender has staged data
 * 
 * If validation fails, show high-visibility cyberpunk alert banner + toast.
 * ────────────────────────────────────────────────────────────────────────────
 */

/**
 * Query /api/v1/transfer/status and validate receiver prerequisites
 * Returns: { canReceive: bool, status: string, message: string }
 */
async function validateTransferStatus() {
  try {
    let token = (sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token'));
    if (!token && typeof window.refreshAccessToken === 'function') {
      token = await window.refreshAccessToken().catch(() => null);
    }
    if (!token) {
      console.warn('[HandTracking] No auth token — cannot validate transfer status');
      return { canReceive: false, status: 'UNAUTHORIZED', message: 'Not authenticated. Please log in again.' };
    }

    const doFetch = (tok) => fetch(`${_getHandTrackingApiBase()}/api/v1/transfer/status`, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${tok}`,
        'Content-Type': 'application/json'
      }
    });

    let response = await doFetch(token);
    if (response.status === 401 && typeof window.refreshAccessToken === 'function') {
      const fresh = await window.refreshAccessToken().catch(() => null);
      if (fresh) {
        token = fresh;
        response = await doFetch(fresh);
      }
    }

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      console.warn('[HandTracking] Transfer status API error:', response.status, errData?.code || errData?.error || '');
      const friendlyMsg = response.status === 401
        ? 'Session expired or not verified. Please sign in again.'
        : response.status === 429
          ? 'Too many status requests. Please wait a moment and show your hand again.'
          : (errData?.message || errData?.detail || errData?.error || 'Cannot validate transfer status');
      return { canReceive: false, status: response.status === 401 ? 'UNAUTHORIZED' : 'ERROR', message: friendlyMsg };
    }

    const data = await response.json();
    const result = data.data || data;

    console.log('[HandTracking] Transfer status:', result.status, '→', result.message);

    return {
      canReceive: result.canReceive === true,
      status: result.status,
      message: result.message,
      details: result
    };

  } catch (err) {
    console.error('[HandTracking] Transfer validation error:', err.message);
    return { canReceive: false, status: 'ERROR', message: 'Network error validating transfer status' };
  }
}

/**
 * Show high-visibility alert banner when gesture is detected but prerequisites not met
 * Displays cyberpunk-styled warning with explicit next steps
 */
function showAlertBanner(status, message) {
  const oldBanner = document.getElementById('receiver-alert-banner');
  if (oldBanner) oldBanner.remove();

  const banner = document.createElement('div');
  banner.id = 'receiver-alert-banner';
  banner.setAttribute('role', 'alert');

  let borderColor = '#00F0FF';
  let bgColor = 'rgba(0, 240, 255, 0.1)';
  let iconName = 'info';
  let titleTxt = 'System Status';

  if (status === 'HAND_NOT_REGISTERED') {
    bgColor = 'rgba(255, 107, 107, 0.1)';
    borderColor = '#FF6B6B';
    iconName = 'warning';
    titleTxt = 'Hand Not Registered';
  } else if (status === 'NO_SENDER_PAYLOAD') {
    bgColor = 'rgba(255, 193, 7, 0.1)';
    borderColor = '#FFC107';
    iconName = 'hourglass_empty';
    titleTxt = 'No Sender Data';
  }

  const card = document.createElement('div');
  card.style.cssText = `background:${bgColor};border:2px solid ${borderColor};border-radius:12px;padding:12px 16px;display:flex;align-items:center;gap:12px;width:100%;max-width:640px;margin:0 auto;`;

  const iconEl = document.createElement('span');
  iconEl.className = 'material-symbols-outlined';
  iconEl.style.cssText = `font-size:24px;color:${borderColor};flex-shrink:0;`;
  iconEl.textContent = iconName;

  const bodyEl = document.createElement('div');
  bodyEl.style.cssText = 'flex:1;min-width:0;';
  const titleEl = document.createElement('div');
  titleEl.style.cssText = `font-weight:700;font-size:13px;color:${borderColor};text-transform:uppercase;letter-spacing:0.06em;`;
  titleEl.textContent = titleTxt;
  const msgEl = document.createElement('div');
  msgEl.id = 'alert-message';
  msgEl.style.cssText = 'font-size:12px;color:#e2e2ec;line-height:1.4;';
  msgEl.textContent = String(message ?? '');

  bodyEl.appendChild(titleEl);
  bodyEl.appendChild(msgEl);
  const dismissBtn = document.createElement('button');
  dismissBtn.id = 'alert-dismiss-btn';
  dismissBtn.type = 'button';
  dismissBtn.style.cssText = `background:none;border:none;color:${borderColor};cursor:pointer;padding:8px;font-size:20px;line-height:1;`;
  dismissBtn.textContent = '×';
  dismissBtn.addEventListener('click', () => banner.remove());

  card.appendChild(iconEl);
  card.appendChild(bodyEl);
  card.appendChild(dismissBtn);
  banner.appendChild(card);

  const slot = document.getElementById('camera-guidance-slot') || document.getElementById('sender-camera-quality-bar')?.parentElement || document.querySelector('main');
  if (slot) {
    slot.prepend(banner);
  } else {
    banner.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:9999;width:calc(100% - 32px);max-width:600px;';
    document.body.appendChild(banner);
  }

  // Auto-dismiss after 8s
  setTimeout(() => {
    if (banner.parentNode) banner.remove();
  }, 8000);
}

/**
 * Dismiss the alert banner
 */
function dismissAlertBanner() {
  const banner = document.getElementById('receiver-alert-banner');
  if (banner) {
    banner.style.animation = 'slideOutUp 0.3s cubic-bezier(0.34, 1.56, 0.64, 1)';
    setTimeout(() => banner.remove(), 300);
  }
}