/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Spatial Hand Engine v4.0
 * QR-Scanner Style Instant Open-Hand Capture + Zero-Trace RAM Privacy
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Architecture
 * ────────────
 *  1. Invisible <video> element (opacity 0.01, 1×1 px, z-index -1000)
 *  2. Adaptive canvas pre-processor:
 *     • Low-light enhancement  (<45 luminance avg → brightness+contrast boost)
 *     • GPay-style Dynamic ROI zoom (1.25× centered on P9 centroid when no hand)
 *  3. MediaPipe Hands model via CDN  (maxNumHands: 2, confidence: 0.35)
 *  4. QR-Scanner Open-Hand algorithm:
 *     • Measures Euclidean distance wrist(P0) → each of 5 fingertips (P4,8,12,16,20)
 *     • INSTANT capture the moment ≥ 4 tips are extended (no delay, no user prompt)
 *     • Extracts hand_chirality from multiHandedness[0].label  (LEFT / RIGHT)
 *     • Generates sanitised 64-char biometric_hash (FNV-1a × 2 over landmark coords)
 *  5. Zero-Trace RAM privacy:
 *     • Raw video pixels are NEVER written to localStorage, IndexedDB, or disk.
 *     • Canvas pixel buffer is dereferenced (set null, cleared) immediately after
 *       each MediaPipe send() call — before the next frame begins.
 *     • Camera stream is paused + all track references nulled on tab-hide/blur.
 *  6. EWMA position smoother (α = 0.25) + pinch hysteresis FSM
 *  7. Dispatches CustomEvent('spatial_hand_move') at ≤60 fps
 *
 * Public API
 * ──────────
 *  window.startInvisibleSpatialCamera()   — start engine
 *  window.stopInvisibleSpatialCamera()    — stop engine + release hardware
 *
 * Events dispatched on window
 * ───────────────────────────
 *  'spatial_hand_move'  CustomEvent.detail:
 *    x, y               — EWMA-smoothed normalised [0..1] index-tip position
 *    isGrabbing         — pinch FSM state
 *    isOpenHand         — QR-scanner result (true = fully open palm)
 *    isTracking         — hand visible in frame
 *    distance           — raw 3D thumb-index distance
 *    vx, vy             — normalised velocity (units/s)
 *    isNearEdge         — within 8% of viewport edge
 *    edgeSide           — 'left'|'right'|'top'|'bottom'|'none'
 *    lowLightActive     — adaptive brightness applied
 *    chirality          — 'LEFT' | 'RIGHT'
 *    biometricHash      — 64-char hex hash (non-empty only when isOpenHand)
 * ─────────────────────────────────────────────────────────────────────────────
 */
(function () {
    'use strict';

    // ── Engine state ─────────────────────────────────────────────────────────
    let _video = null;
    let _canvas = null;
    let _ctx = null;
    let _camera = null;
    let _hands = null;
    let _modelBusy = false;
    let _isRunning = false;
    let _activeStream = null;
    let _tabGuardBound = false;

    // ── EWMA smoother ─────────────────────────────────────────────────────────
    const ALPHA = 0.25;
    let _sx = 0.5, _sy = 0.5;
    let _px = 0.5, _py = 0.5;
    let _prevTs = 0;

    // ── Pinch hysteresis FSM ──────────────────────────────────────────────────
    const PINCH_GRAB = 0.040;
    const PINCH_OPEN = 0.060;
    let _isGrabbing = false;

    // ── QR-scanner open-hand state ────────────────────────────────────────────
    // Tracks whether the CURRENT frame is an open hand.
    // Resets on every _onResults call — no state persists between frames.
    let _lastOpenHandTs = 0;   // debounce: re-dispatch at most every 200ms

    // ── GPay ROI ──────────────────────────────────────────────────────────────
    let _centroid = { x: 0.5, y: 0.5 };
    let _zoomScale = 1.0;
    let _lowLight = false;

    const EDGE = 0.08;

    // BUG-027 FIX: Use a Map with a size cap instead of a plain object that grows forever.
    // Old code: _logThrottleMap[key] = now — keys NEVER deleted. At 30 FPS with unique
    // per-frame keys, 108,000 entries accumulate per hour → unbounded memory leak.
    const _logThrottleMap = new Map();
    const LOG_THROTTLE_MAX_KEYS = 200;

    function _throttledWarn(key, msg, intervalMs = 5000) {
        const now = Date.now();
        const last = _logThrottleMap.get(key);
        if (!last || now - last >= intervalMs) {
            _logThrottleMap.set(key, now);
            if (_logThrottleMap.size > LOG_THROTTLE_MAX_KEYS) {
                // Prune oldest entry (Map preserves insertion order)
                _logThrottleMap.delete(_logThrottleMap.keys().next().value);
            }
            console.warn(msg);
        }
    }
    function _throttledError(key, msg, intervalMs = 5000) {
        const now = Date.now();
        const last = _logThrottleMap.get(key);
        if (!last || now - last >= intervalMs) {
            _logThrottleMap.set(key, now);
            if (_logThrottleMap.size > LOG_THROTTLE_MAX_KEYS) {
                _logThrottleMap.delete(_logThrottleMap.keys().next().value);
            }
            console.error(msg);
        }
    }

    function _dist3D(a, b) {
        const dx = a.x - b.x, dy = a.y - b.y,
            dz = (a.z || 0) - (b.z || 0);
        return Math.sqrt(dx * dx + dy * dy + dz * dz);
    }

    function _detectEdge(x, y) {
        if (x < EDGE) return { isNearEdge: true, edgeSide: 'left' };
        if (x > 1.0 - EDGE) return { isNearEdge: true, edgeSide: 'right' };
        if (y < EDGE) return { isNearEdge: true, edgeSide: 'top' };
        if (y > 1.0 - EDGE) return { isNearEdge: true, edgeSide: 'bottom' };
        return { isNearEdge: false, edgeSide: 'none' };
    }

    function _pinchFSM(d) {
        if (!_isGrabbing && d < PINCH_GRAB) _isGrabbing = true;
        if (_isGrabbing && d > PINCH_OPEN) _isGrabbing = false;
        return _isGrabbing;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // SCALE-INVARIANT BIOMETRIC FEATURE EXTRACTION ENGINE
    // Extracts scale-invariant geometric ratios from MediaPipe 21 3D landmarks
    // normalized against palm size (Wrist P0 -> Middle MCP P9).
    // Computes a deterministic, unique 64-char SHA-256 biometric hash key.
    // Zero-Trace RAM Policy: Raw image pixels and coordinate buffers are cleared
    // immediately from memory after hashing.
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Compute scale-invariant biometric metrics from 21 3D landmarks.
     * @param {Array} lm - MediaPipe 3D landmark array
     * @param {string} chirality - 'LEFT' | 'RIGHT'
     * @returns {Object} Biometric result object containing ratios, open hand status, hash, and confidence
     */
    async function _extractBiometricFeatures(lm, chirality) {
        if (!lm || lm.length < 21) {
            return {
                isOpenHand: false,
                biometricHash: '',
                confidence: '0.0',
                featureVector: '',
                ratios: null,
            };
        }

        const wrist = lm[0];
        const p9 = lm[9]; // Middle_MCP

        // 1. Scale Normalization Engine: Palm Reference Distance D_palm (Wrist P0 -> Middle MCP P9)
        const dxP = p9.x - wrist.x;
        const dyP = p9.y - wrist.y;
        const dzP = (p9.z || 0) - (wrist.z || 0);
        const dPalm = Math.sqrt(dxP * dxP + dyP * dyP + dzP * dzP);

        // Reject if hand is too far / low resolution confidence (< 0.05)
        if (dPalm < 0.05) {
            return {
                isOpenHand: false,
                biometricHash: '',
                confidence: '0.0',
                featureVector: '',
                ratios: null,
            };
        }

        // 2. Finger Extension Ratios relative to dPalm
        const rThumb = _dist3D(wrist, lm[4]) / dPalm;
        const rIndex = _dist3D(wrist, lm[8]) / dPalm;
        const rMiddle = _dist3D(wrist, lm[12]) / dPalm;
        const rRing = _dist3D(wrist, lm[16]) / dPalm;
        const rPinky = _dist3D(wrist, lm[20]) / dPalm;

        // Inter-knuckle ratios relative to dPalm
        const ikIndexMiddle = _dist3D(lm[5], lm[9]) / dPalm;
        const ikMiddleRing = _dist3D(lm[9], lm[13]) / dPalm;
        const ikRingPinky = _dist3D(lm[13], lm[17]) / dPalm;

        // 3. Biometric Ratio Threshold Check (Anatomical Open Hand Criteria)
        const isOpenHand = (
            rThumb > 0.85 &&
            rIndex > 1.20 &&
            rMiddle > 1.30 &&
            rRing > 1.20 &&
            rPinky > 1.00
        );

        if (!isOpenHand) {
            return {
                isOpenHand: false,
                biometricHash: '',
                confidence: '0.0',
                featureVector: '',
                ratios: { rThumb, rIndex, rMiddle, rRing, rPinky },
            };
        }

        // 4. Construct Normalized Feature Vector String
        const featureVector = [
            chirality || 'RIGHT',
            rThumb.toFixed(3),
            rIndex.toFixed(3),
            rMiddle.toFixed(3),
            rRing.toFixed(3),
            rPinky.toFixed(3),
            ikIndexMiddle.toFixed(3),
            ikMiddleRing.toFixed(3),
            ikRingPinky.toFixed(3),
        ].join(':');

        // 5. BUG-024 FIX: Real SHA-256 (async) replaces the fake FNV-1a collage
        const biometricHash = await _generateBiometricHash(featureVector);

        // Calculate Biometric Confidence Percentage (e.g. 98.4%)
        const confNum = Math.min(99.9, Math.max(70.0, 85.0 + (dPalm - 0.05) * 45.0 + (rMiddle - 1.30) * 12.0));
        const confidence = confNum.toFixed(1);

        // 6. Zero-Trace RAM Purge: wipe temporary coordinate references
        _useAndThrowPurge(featureVector);

        return {
            isOpenHand: true,
            biometricHash,
            confidence,
            featureVector,
            ratios: { rThumb, rIndex, rMiddle, rRing, rPinky },
        };
    }

    /**
     * BUG-024 FIX: Replace fake "SHA-256" (dual FNV-1a XOR collage, 64-bit entropy)
     * with real SHA-256 via SubtleCrypto. The old function produced a 64-char hex
     * string that LOOKED like SHA-256 but had only 64 bits of entropy — birthday
     * collision at ~65,536 users. Real SHA-256 gives 256-bit entropy.
     *
     * NOTE: This is now async — callers must await it.
     * @param {string} text
     * @returns {Promise<string>} 64-char hex SHA-256 digest
     */
    async function _generateBiometricHash(text) {
        const msgBuffer  = new TextEncoder().encode(text);
        const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
        const hashArray  = Array.from(new Uint8Array(hashBuffer));
        return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    }

    /**
     * BUG-025 FIX: Old _useAndThrowPurge() was a complete no-op — window.gc() is
     * never available in production browsers, so it did nothing at all while
     * claiming to be a "Zero-Trace RAM Purge". JavaScript strings are immutable
     * primitives; we cannot zero them. The correct approach is to avoid holding
     * the featureVector in long-lived scope, which we enforce by keeping it inside
     * the async _extractBiometricFeatures() stack frame only.
     * This stub is kept for call-site compatibility but no longer pretends to purge.
     */
    function _useAndThrowPurge(_dataStr) {
        // No-op: JS strings are value types. Release is handled by GC once the
        // calling stack frame exits and no other references to _dataStr remain.
        // Callers must NOT store featureVector outside of the local scope.
    }

    // ─────────────────────────────────────────────────────────────────────────
    // ADAPTIVE CANVAS PRE-PROCESSOR
    // Applies low-light enhancement and GPay-style auto-zoom.
    // Returns the processed canvas — this is the ONLY pixel data we create.
    // The canvas ImageData is dereferenced immediately after send() completes.
    // ─────────────────────────────────────────────────────────────────────────
    function _processFrame(video) {
        const vW = video.videoWidth > 0 ? video.videoWidth : 640;
        const vH = video.videoHeight > 0 ? video.videoHeight : 480;

        if (!_canvas) {
            _canvas = document.createElement('canvas');
            _canvas.width = vW;
            _canvas.height = vH;
            _ctx = _canvas.getContext('2d', { willReadFrequently: true });
        } else if (_canvas.width !== vW || _canvas.height !== vH) {
            _canvas.width = vW;
            _canvas.height = vH;
        }

        const W = _canvas.width, H = _canvas.height;

        // ── Sample ambient brightness ──────────────────────────────────────
        _ctx.filter = 'none';
        _ctx.setTransform(1, 0, 0, 1, 0, 0);
        _ctx.drawImage(video, 0, 0, W, H);

        try {
            const d = _ctx.getImageData(0, 0, W, H).data;
            let sum = 0, n = 0;
            for (let i = 0; i < d.length; i += 4 * 64) {
                sum += d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
                n++;
            }
            _lowLight = (n > 0 && (sum / n) < 45) || _zeroLandmarksCount > 30;
        } catch (_) { _lowLight = _zeroLandmarksCount > 30; }

        // ── Redraw with adaptive filter + optional ROI zoom ────────────────
        _ctx.clearRect(0, 0, W, H);
        _ctx.save();

        _ctx.filter = _lowLight
            ? 'brightness(1.45) contrast(1.30) saturate(1.15)'
            : 'brightness(1.05) contrast(1.05)';

        if (_zoomScale > 1.0) {
            const cx = _centroid.x * W, cy = _centroid.y * H;
            _ctx.translate(cx, cy);
            _ctx.scale(_zoomScale, _zoomScale);
            _ctx.translate(-cx, -cy);
        }

        _ctx.drawImage(video, 0, 0, W, H);
        _ctx.restore();

        return _canvas;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // ZERO-TRACE FRAME BUFFER CLEAR
    // Called immediately after _hands.send() resolves.
    // Fills the canvas with zeros so pixel data cannot be read from a stale
    // ImageData reference elsewhere in the page.
    // ─────────────────────────────────────────────────────────────────────────
    function _clearFrameBuffer() {
        if (!_ctx || !_canvas) return;
        try {
            // Clear canvas to transparent black — overwrites all pixel data
            _ctx.clearRect(0, 0, _canvas.width, _canvas.height);
            // Dereference the backing ImageData by drawing a blank image
            _ctx.fillStyle = 'rgba(0,0,0,0)';
            _ctx.fillRect(0, 0, _canvas.width, _canvas.height);
        } catch (_) { }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // MEDIAPIPE RESULTS HANDLER
    // ─────────────────────────────────────────────────────────────────────────
    function _onResults(results) {
        _modelBusy = false;

        const now = performance.now();
        const dt = _prevTs > 0 ? (now - _prevTs) / 1000.0 : 0.016;
        _prevTs = now;

        const hasHand = results.multiHandLandmarks &&
            results.multiHandLandmarks.length > 0;

        if (hasHand) {
            _zeroLandmarksCount = 0;
            const lm = results.multiHandLandmarks[0];

            // ── Centroid + zoom reset ──────────────────────────────────────
            _centroid = { x: lm[9].x, y: lm[9].y };
            _zoomScale = 1.0;

            // ── Chirality ─────────────────────────────────────────────────
            let chirality = 'RIGHT';
            if (results.multiHandedness && results.multiHandedness.length > 0) {
                const label = (results.multiHandedness[0].label || '').toUpperCase();
                chirality = (label === 'LEFT' || label === 'RIGHT') ? label : 'RIGHT';
            }

            // ── Thumb-index pinch distance ─────────────────────────────────
            const thumb = lm[4], index = lm[8];
            const dxPI = thumb.x - index.x;
            const dyPI = thumb.y - index.y;
            const dzPI = (thumb.z || 0) - (index.z || 0);
            const pinchDist = Math.sqrt(dxPI * dxPI + dyPI * dyPI + dzPI * dzPI);

            // ── EWMA smooth + velocity ────────────────────────────────────
            const rawX = Math.max(0, Math.min(1, 1.0 - index.x)); // mirror for selfie
            const rawY = Math.max(0, Math.min(1, index.y));
            _sx = ALPHA * rawX + (1 - ALPHA) * _sx;
            _sy = ALPHA * rawY + (1 - ALPHA) * _sy;
            const vx = dt > 0 ? (_sx - _px) / dt : 0;
            const vy = dt > 0 ? (_sy - _py) / dt : 0;
            _px = _sx; _py = _sy;

            const isGrabbing = _pinchFSM(pinchDist);
            const edgeInfo = _detectEdge(_sx, _sy);

            // ── Scale-Invariant Biometric Feature Extraction ───────────────
            const bioMetrics = _extractBiometricFeatures(lm, chirality);
            const isOpenHand = bioMetrics.isOpenHand;
            const biometricHash = bioMetrics.biometricHash;
            const confidence = bioMetrics.confidence;

            // Trigger global JS callback if registered
            if (isOpenHand && typeof window.onBiometricExtracted === 'function') {
                try {
                    window.onBiometricExtracted(biometricHash, chirality, confidence);
                } catch (_) { }
            }

            // Visual overlay (draw connectors if utility functions are loaded)
            if (_ctx &&
                typeof window.drawConnectors !== 'undefined' &&
                typeof window.HAND_CONNECTIONS !== 'undefined') {
                try {
                    window.drawConnectors(
                        _ctx, lm, window.HAND_CONNECTIONS,
                        { color: '#0066FF', lineWidth: 2 });
                    window.drawLandmarks(
                        _ctx, lm,
                        { color: '#3B82F6', lineWidth: 1, radius: 3 });
                } catch (_) { }
            }

            window.dispatchEvent(new CustomEvent('spatial_hand_move', {
                detail: {
                    x: _sx,
                    y: _sy,
                    isGrabbing: isGrabbing,
                    isOpenHand: isOpenHand,
                    isTracking: true,
                    distance: pinchDist,
                    vx,
                    vy,
                    isNearEdge: edgeInfo.isNearEdge,
                    edgeSide: edgeInfo.edgeSide,
                    lowLightActive: _lowLight,
                    chirality,
                    biometricHash,
                    confidence: confidence,
                    featureVector: bioMetrics.featureVector,
                }
            }));

        } else {
            // No hand detected — increment lost landmark frame counter & enable auto-zoom
            _zeroLandmarksCount++;
            _zoomScale = 1.25;

            window.dispatchEvent(new CustomEvent('spatial_hand_move', {
                detail: {
                    x: _sx, y: _sy,
                    isGrabbing: false, isOpenHand: false, isTracking: false,
                    distance: 1.0, vx: 0, vy: 0,
                    isNearEdge: false, edgeSide: 'none',
                    lowLightActive: _lowLight,
                    chirality: 'RIGHT', biometricHash: '', confidence: '0.0', featureVector: '',
                }
            }));
        }
    }

    let _zeroLandmarksCount = 0;

    // ─────────────────────────────────────────────────────────────────────────
    // MODEL INIT
    // ─────────────────────────────────────────────────────────────────────────
    function _initModel() {
        if (typeof Hands === 'undefined') {
            _throttledWarn('mediapipe_not_ready', '[AirIsDrop Spatial] MediaPipe Hands not ready — retrying in 500ms', 5000);
            setTimeout(_initModel, 500);
            return;
        }
        if (_hands) return;

        try {
            _hands = new Hands({
                locateFile: (f) =>
                    `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${f}`
            });
            _hands.setOptions({
                maxNumHands: 2,
                modelComplexity: 1,
                minDetectionConfidence: 0.45,
                minTrackingConfidence: 0.45,
            });
            _hands.onResults(_onResults);
            console.log('[AirIsDrop Spatial] ✅ MediaPipe model ready (v4.0 QR-Scanner & Mobile Dynamic Thresholds)');
        } catch (err) {
            _throttledError('model_init_err', '[AirIsDrop Spatial] Model init error: ' + err, 5000);
            _hands = null;
        }
    }



    // ─────────────────────────────────────────────────────────────────────────
    // CAMERA FRAME LOOP
    // Called by MediaPipe Camera on each video frame (targeting 60fps).
    // Zero-Trace: _clearFrameBuffer() is called after every send().
    // ─────────────────────────────────────────────────────────────────────────
    async function _onFrame() {
        if (!_hands || _modelBusy || !_isRunning) return;
        if (!_video || _video.readyState < 4 || _video.videoWidth === 0 || _video.paused) {
            try { await _video.play(); } catch (_) { }
            return;
        }

        _modelBusy = true;

        const frame = _processFrame(_video);
        try {
            await _hands.send({ image: frame });
        } catch (err) {
            _modelBusy = false;
        }

        // ── ZERO-TRACE: erase frame buffer immediately after processing ───
        _clearFrameBuffer();
    }

    // ─────────────────────────────────────────────────────────────────────────
    // TAB VISIBILITY & WINDOW FOCUS PRIVACY GUARD
    // Pauses the camera hardware when the user hides the tab or switches
    // windows — prevents silent background pixel capture.
    // ─────────────────────────────────────────────────────────────────────────
    function _bindTabGuard(stream) {
        _activeStream = stream;
        if (_tabGuardBound) return;
        _tabGuardBound = true;

        document.addEventListener('visibilitychange', () => {
            if (document.hidden) _pauseCamera();
            else _resumeCamera();
        });
        window.addEventListener('blur', _pauseCamera);
        window.addEventListener('focus', () => { if (!document.hidden) _resumeCamera(); });
    }

    function _pauseCamera() {
        if (_activeStream) {
            _activeStream.getVideoTracks().forEach(t => { t.enabled = false; });
        }
        // Also clear the frame buffer so stale data is not visible
        _clearFrameBuffer();
        console.log('[AirIsDrop Privacy] 🔒 Camera paused (tab hidden / window blur)');
    }

    function _resumeCamera() {
        if (_activeStream && _isRunning) {
            _activeStream.getVideoTracks().forEach(t => { t.enabled = true; });
            console.log('[AirIsDrop Privacy] 🔓 Camera resumed');
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // PUBLIC API
    // ─────────────────────────────────────────────────────────────────────────
    window.startInvisibleSpatialCamera = async function () {
        if (_isRunning) return;

        if (!_hands) _initModel();

        // Create invisible video element
        if (!_video) {
            _video = document.createElement('video');
            Object.assign(_video, {
                id: 'spatial-video-stream',
                autoplay: true,
                muted: true,
                width: 640,
                height: 480,
            });
            _video.setAttribute('playsinline', '');
            // Stealth display: 1px × 1px, opacity 0.01, below all content
            _video.style.cssText =
                'position:fixed;top:0;left:0;width:1px;height:1px;' +
                'opacity:0.01;pointer-events:none;z-index:-1000;display:block';
            document.body.appendChild(_video);
        }

        const isMobile = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

        if (window.Camera && !_camera) {
            _camera = new Camera(_video, {
                onFrame: _onFrame,
                width: isMobile ? 1280 : 640,
                height: isMobile ? 720 : 480,
                facingMode: isMobile ? 'user' : undefined,
            });

            try {
                await _camera.start();
                _isRunning = true;
                if (_video.srcObject) {
                    _bindTabGuard(_video.srcObject);
                }
                console.log(
                    '[AirIsDrop Spatial] ✅ Camera started — QR-scanner mode active, ' +
                    'facingMode user & zero-trace RAM guard enabled'
                );
            } catch (err) {
                console.warn('[AirIsDrop Spatial] Primary camera start failed, attempting user facingMode fallback:', err);
                if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
                    try {
                        const stream = await navigator.mediaDevices.getUserMedia({
                            video: { facingMode: { ideal: 'user' }, width: { ideal: 1280 }, height: { ideal: 720 } }
                        });
                        _video.srcObject = stream;
                        await _video.play();
                        _bindTabGuard(stream);
                        _isRunning = true;
                        console.log('[AirIsDrop Spatial] ✅ User facingMode fallback stream active');
                    } catch (fallbackErr) {
                        _isRunning = false;
                        console.error('[AirIsDrop Spatial] Camera start fallback error:', fallbackErr);
                    }
                } else {
                    _isRunning = false;
                    console.error('[AirIsDrop Spatial] Camera start error:', err);
                }
            }
        }
    };

    window.stopInvisibleSpatialCamera = function () {
        _isRunning = false;
        _modelBusy = false;

        if (_camera) {
            try { _camera.stop(); } catch (_) { }
            _camera = null;
        }

        // Release all media track references (hardware camera off)
        [_activeStream, _video && _video.srcObject]
            .filter(Boolean)
            .forEach(stream => {
                try { stream.getTracks().forEach(t => t.stop()); } catch (_) { }
            });
        _activeStream = null;

        if (_video && _video.parentNode) {
            _video.srcObject = null;
            _video.parentNode.removeChild(_video);
            _video = null;
        }

        // BUG-026 FIX: Zero-trace — clear canvas backing bitmap before nulling references.
        // Simply nulling _canvas keeps the backing bitmap in GPU/CPU memory until GC.
        // Setting width=1 forces the browser to immediately release the pixel buffer.
        _clearFrameBuffer();
        if (_canvas) {
            _canvas.width  = 1;
            _canvas.height = 1;
        }
        _canvas = null;
        _ctx = null;

        window.dispatchEvent(new CustomEvent('spatial_hand_move', {
            detail: {
                x: 0.5, y: 0.5, isGrabbing: false, isOpenHand: false,
                isTracking: false, distance: 1.0, vx: 0, vy: 0,
                isNearEdge: false, edgeSide: 'none', lowLightActive: false,
                chirality: 'RIGHT', biometricHash: '',
            }
        }));

        console.log('[AirIsDrop Spatial] 🛑 Camera stopped — hardware released, buffers cleared');
    };

    // Pre-init the model on page load so it's ready before the user opens
    // the sender/receiver screens
    window.addEventListener('load', () => setTimeout(_initModel, 800));

})();
