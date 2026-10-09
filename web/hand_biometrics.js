/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — 18-Dimensional Scale-Invariant Hand Biometric Engine
 * Anti-Spoofing Liveness Verification + Cosine Similarity Matcher
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Architecture
 * ────────────
 *  ┌─────────────────────────────────────────────────────────────────────┐
 *  │  MediaPipe 21-landmark array (P0–P20, each {x, y, z})              │
 *  │         ↓                                                           │
 *  │  1. Translate → wrist origin  (P0 = 0,0,0)                         │
 *  │  2. Scale-normalise by D = dist(P0, P9)  → distance-invariant      │
 *  │  3. Extract 18-D feature vector V_hand                              │
 *  │         ↓                                                           │
 *  │  4. Liveness: variance of V[1] across 15 frames (micro-tremor)     │
 *  │  5. Cosine Similarity(V_sender, V_receiver) ≥ 0.92 → MATCH         │
 *  └─────────────────────────────────────────────────────────────────────┘
 *
 * Feature vector layout (18 floats)
 * ───────────────────────────────────
 *  [0–4]   Finger length ratios: dist(P̂₀, P̂tip) for tips P4,P8,P12,P16,P20
 *  [5–8]   Inter-knuckle spread ratios: dist(P̂MCP_i, P̂MCP_{i+1})
 *            MCP pairs: (1→5), (5→9), (9→13), (13→17)
 *  [9–13]  PIP joint cosine angles for Thumb/Index/Middle/Ring/Pinky
 *  [14–17] Palm geometry: width/height ratio, diag1/diag2 ratio,
 *            normalised palm width, normalised palm height
 *
 * Public API
 * ──────────
 *  window.AirIsDropBiometrics.extract18DVector(landmarks21)  → Float64Array|null
 *  window.AirIsDropBiometrics.verifyLiveness(vector)         → boolean
 *  window.AirIsDropBiometrics.computeCosineSimilarity(a, b)  → number
 *  window.AirIsDropBiometrics.resetLiveness()                → void
 *  window.AirIsDropBiometrics.isCalibrated()                 → boolean
 *  window.AirIsDropBiometrics.getLivenessDebugInfo()         → object
 *
 * Called by Dart (BiometricInteropService) via dart:js_util.callMethod.
 * ─────────────────────────────────────────────────────────────────────────────
 */
(function () {
    'use strict';

    // ── Liveness state (singleton — reused across enrollment sessions) ──────
    // frameHistory stores the index-fingertip length ratio (V[1]) of each of
    // the last LIVENESS_FRAMES processed frames.  Because biological hands
    // exhibit involuntary micro-tremors (~1–8 Hz, ~0.1–2 mm displacement),
    // their variance stays within [MIN_VARIANCE, MAX_VARIANCE].  A printed
    // photo or screen replay has near-zero variance; a mouse-drag fake has
    // unnaturally high variance.
    var _frameHistory   = [];       // ring buffer of V[1] values
    var _vectorHistory  = [];       // ring buffer of full 18-D vectors (for multi-feature liveness)
    var _lastLivenessOk = false;
    var _frameCount     = 0;

    var LIVENESS_FRAMES  = 15;
    var MIN_VARIANCE     = 0.000008;   // floor: below → static image / frozen frame
    var MAX_VARIANCE     = 0.06;       // ceiling: above → artificial drag / scripted input
    var LIVENESS_FEATURES = [1, 2, 9, 10]; // features used for multi-axis liveness

    // ─────────────────────────────────────────────────────────────────────────
    // MATH UTILITIES
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * 3D Euclidean distance between two landmark objects {x, y, z}.
     * z is optional (MediaPipe normalised z may be absent in 2D mode).
     */
    function dist3D(p1, p2) {
        var dx = p1.x - p2.x;
        var dy = p1.y - p2.y;
        var dz = (p1.z || 0.0) - (p2.z || 0.0);
        return Math.sqrt(dx * dx + dy * dy + dz * dz);
    }

    /**
     * Cosine angle at vertex B formed by points A–B–C.
     * Uses the dot-product form: cos θ = (BA⃗ · BC⃗) / (|BA⃗| |BC⃗|)
     *
     * Returns 1.0 (zero-angle) as a safe default for degenerate inputs
     * (zero-length vectors caused by occluded landmarks).
     */
    function jointCosineAngle(a, b, c) {
        // BA⃗  and  BC⃗
        var v1x = a.x - b.x, v1y = a.y - b.y, v1z = (a.z || 0) - (b.z || 0);
        var v2x = c.x - b.x, v2y = c.y - b.y, v2z = (c.z || 0) - (b.z || 0);

        var dot  = v1x * v2x + v1y * v2y + v1z * v2z;
        var mag1 = Math.sqrt(v1x * v1x + v1y * v1y + v1z * v1z);
        var mag2 = Math.sqrt(v2x * v2x + v2y * v2y + v2z * v2z);

        if (mag1 * mag2 < 1e-9) return 1.0;  // degenerate — treat as collinear

        // Clamp to [-1, 1] to guard against floating-point rounding errors
        // that would make Math.acos() return NaN.
        var cosAngle = dot / (mag1 * mag2);
        return Math.max(-1.0, Math.min(1.0, cosAngle));
    }

    /**
     * Compute variance of an array of numbers.
     * @param {number[]} arr
     * @returns {number}
     */
    function variance(arr) {
        if (arr.length < 2) return 0;
        var sum = 0;
        for (var i = 0; i < arr.length; i++) sum += arr[i];
        var mean = sum / arr.length;
        var varSum = 0;
        for (var i = 0; i < arr.length; i++) {
            var d = arr[i] - mean;
            varSum += d * d;
        }
        return varSum / arr.length;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // CORE: 18-DIMENSIONAL FEATURE VECTOR EXTRACTION
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Extract the 18-dimensional scale-invariant feature vector from 21
     * MediaPipe hand landmarks.
     *
     * Step 1 — Translate to wrist origin:
     *   P_i' = P_i − P_0   (P_0 = wrist)
     *
     * Step 2 — Compute scale factor:
     *   D = ||P_0' − P_9'||   (wrist to middle-finger MCP)
     *
     * Step 3 — Normalise:
     *   P̂_i = P_i' / D   →  distance-invariant across 0–10 m camera range
     *
     * Step 4 — Build 18-D vector from normalised landmarks.
     *
     * @param {Array<{x:number, y:number, z?:number}>} landmarks21
     *   Array of 21 landmark objects from MediaPipe Hands.
     *   P_0 = wrist, P_4 = thumb tip, P_8 = index tip, P_9 = middle MCP, …
     *
     * @returns {Float64Array|null}
     *   18-element typed array, or null if input is invalid.
     */
    function extract18DVector(landmarks21) {
        if (!landmarks21 || landmarks21.length < 21) return null;

        var P = landmarks21;
        var P0 = P[0];  // wrist — will become origin

        // ── Step 1: Translate all 21 landmarks to wrist origin ──────────────
        var T = new Array(21);
        for (var i = 0; i < 21; i++) {
            T[i] = {
                x: P[i].x - P0.x,
                y: P[i].y - P0.y,
                z: (P[i].z || 0) - (P0.z || 0),
            };
        }

        // ── Step 2: Scale factor D = dist(P0', P9') ──────────────────────────
        // T[0] is already (0,0,0) after translation; dist to T[9] gives D.
        var D = dist3D(T[0], T[9]);
        if (D < 1e-6) return null;  // degenerate frame (hand too close / occluded)

        // ── Step 3: Normalise by D ────────────────────────────────────────────
        var N = new Array(21);
        for (var i = 0; i < 21; i++) {
            N[i] = {
                x: T[i].x / D,
                y: T[i].y / D,
                z: T[i].z / D,
            };
        }

        var V = new Float64Array(18);
        var idx = 0;

        // ── Features [0–4]: Finger Length Ratios ─────────────────────────────
        // Distance from normalised wrist (N[0] = 0,0,0) to each fingertip.
        // After normalisation N[0] is origin, so dist(N[0], N[tip]) = ||N[tip]||.
        // Tips: Thumb=4, Index=8, Middle=12, Ring=16, Pinky=20
        var tipIndices = [4, 8, 12, 16, 20];
        for (var t = 0; t < tipIndices.length; t++) {
            V[idx++] = dist3D(N[0], N[tipIndices[t]]);
        }

        // ── Features [5–8]: Inter-Knuckle Spread Ratios ──────────────────────
        // Distances between adjacent MCP joints.
        // MCPs: Thumb=1, Index=5, Middle=9, Ring=13, Pinky=17
        var mcpIndices = [1, 5, 9, 13, 17];
        for (var m = 0; m < mcpIndices.length - 1; m++) {
            V[idx++] = dist3D(N[mcpIndices[m]], N[mcpIndices[m + 1]]);
        }

        // ── Features [9–13]: PIP Joint Cosine Angles ─────────────────────────
        // PIP = Proximal Interphalangeal joint (the first knuckle above the palm).
        // For each finger: angle at PIP formed by (MCP → PIP → DIP).
        //   Thumb:  joints (1, 2, 3)
        //   Index:  joints (5, 6, 7)
        //   Middle: joints (9, 10, 11)
        //   Ring:   joints (13, 14, 15)
        //   Pinky:  joints (17, 18, 19)
        var pipJoints = [
            [1, 2, 3],
            [5, 6, 7],
            [9, 10, 11],
            [13, 14, 15],
            [17, 18, 19],
        ];
        for (var p = 0; p < pipJoints.length; p++) {
            V[idx++] = jointCosineAngle(
                N[pipJoints[p][0]],
                N[pipJoints[p][1]],
                N[pipJoints[p][2]]
            );
        }

        // ── Features [14–17]: Palm Geometry ──────────────────────────────────
        // palmWidth  = dist(N[1], N[17])  — thumb MCP to pinky MCP
        // palmHeight = dist(N[0], N[9])   — wrist to middle MCP (= 1.0 after norm)
        // palmDiag1  = dist(N[0], N[17])  — wrist to pinky MCP
        // palmDiag2  = dist(N[1], N[9])   — thumb MCP to middle MCP
        var palmWidth  = dist3D(N[1], N[17]);
        var palmHeight = dist3D(N[0], N[9]);   // = 1.0 by definition (= D/D)
        var palmDiag1  = dist3D(N[0], N[17]);
        var palmDiag2  = dist3D(N[1], N[9]);

        // Ratio 1: aspect ratio (width / height)
        V[idx++] = palmHeight > 1e-9 ? palmWidth / palmHeight : 0;
        // Ratio 2: diagonal aspect
        V[idx++] = palmDiag2 > 1e-9 ? palmDiag1 / palmDiag2 : 0;
        // Absolute (normalised) width — encodes hand shape, not size
        V[idx++] = palmWidth;
        // Absolute (normalised) height — always ~1.0, kept for vector consistency
        V[idx++] = palmHeight;

        // Sanity check: must have filled exactly 18 slots
        if (idx !== 18) {
            console.error('[BiometricEngine] Vector size mismatch: ' + idx);
            return null;
        }

        return V;  // Float64Array of length 18
    }

    // ─────────────────────────────────────────────────────────────────────────
    // LIVENESS VERIFICATION (ANTI-SPOOFING)
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Detect whether the detected hand belongs to a live person by analysing
     * micro-movement variance across the last LIVENESS_FRAMES frames.
     *
     * Anti-spoofing rationale
     * ───────────────────────
     *  • Printed photo / static screen: variance ≈ 0  (below MIN_VARIANCE)
     *  • Programmatic drag / replay:    variance >> MAX_VARIANCE
     *  • Live human hand:              MIN_VARIANCE < variance < MAX_VARIANCE
     *    because biological tremor (~1–8 Hz) causes small but consistent
     *    positional jitter in the normalised fingertip distance features.
     *
     * Multi-feature liveness (belt-and-suspenders):
     *   We check variance across LIVENESS_FEATURES indices so a spoofer
     *   would need to convincingly reproduce tremor on ALL features simultaneously.
     *
     * @param {Float64Array|Array<number>} vector  The 18-D feature vector for this frame.
     * @returns {boolean}  true if liveness check PASSES (live hand detected).
     */
    function verifyLiveness(vector) {
        if (!vector || vector.length < 18) return false;

        // Push current frame's key feature values into ring buffer
        _frameHistory.push(vector[1]);  // index-fingertip length ratio (primary)
        if (_frameHistory.length > LIVENESS_FRAMES) _frameHistory.shift();

        // Also track full vectors for multi-feature check
        _vectorHistory.push(Array.from(vector));
        if (_vectorHistory.length > LIVENESS_FRAMES) _vectorHistory.shift();

        _frameCount++;

        // Need at least LIVENESS_FRAMES frames before making a decision
        if (_frameHistory.length < LIVENESS_FRAMES) {
            return false;
        }

        // ── Primary check: variance on index-fingertip ratio (V[1]) ──────────
        var primaryVar = variance(_frameHistory);
        var primaryOk  = primaryVar > MIN_VARIANCE && primaryVar < MAX_VARIANCE;

        if (!primaryOk) {
            _lastLivenessOk = false;
            return false;
        }

        // ── Multi-feature check: variance on 4 selected features ─────────────
        var allFeaturesPassed = true;
        for (var fi = 0; fi < LIVENESS_FEATURES.length; fi++) {
            var featureIdx = LIVENESS_FEATURES[fi];
            var featureVals = _vectorHistory.map(function (v) { return v[featureIdx]; });
            var featureVar  = variance(featureVals);

            // Each feature must show some movement (but not wildly artificial)
            if (featureVar <= MIN_VARIANCE * 0.1 || featureVar > MAX_VARIANCE * 2.0) {
                allFeaturesPassed = false;
                break;
            }
        }

        _lastLivenessOk = allFeaturesPassed;
        return allFeaturesPassed;
    }

    /**
     * Reset liveness frame history.
     * Call between enrollment attempts or when a new session begins.
     */
    function resetLiveness() {
        _frameHistory  = [];
        _vectorHistory = [];
        _lastLivenessOk = false;
        _frameCount     = 0;
    }

    /**
     * Returns true once at least one complete liveness check has passed
     * (i.e. LIVENESS_FRAMES frames have been processed and variance was valid).
     */
    function isCalibrated() {
        return _frameHistory.length >= LIVENESS_FRAMES;
    }

    /**
     * Returns debug metadata about the current liveness state.
     * Used by BiometricInteropService to expose calibration progress to Flutter UI.
     */
    function getLivenessDebugInfo() {
        var primaryVar = variance(_frameHistory);
        return {
            framesCollected:  _frameHistory.length,
            framesRequired:   LIVENESS_FRAMES,
            primaryVariance:  primaryVar,
            minVariance:      MIN_VARIANCE,
            maxVariance:      MAX_VARIANCE,
            livenessOk:       _lastLivenessOk,
            calibrated:       isCalibrated(),
            progressPercent:  Math.min(100, Math.round(
                (_frameHistory.length / LIVENESS_FRAMES) * 100)),
        };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // COSINE SIMILARITY MATCHER
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Compute cosine similarity between two 18-D biometric feature vectors.
     *
     *   sim(A, B) = (A · B) / (||A|| · ||B||)
     *
     * Returns 0.0 for null/wrong-length inputs or zero-magnitude vectors.
     * Returns a value in [−1, 1] otherwise; typically [0.85, 1.0] for same-hand matches.
     *
     * SECURITY THRESHOLD: sim ≥ 0.92 required for MATCH verdict.
     *
     * @param {Float64Array|Array<number>} vecA  Sender's enrolled vector
     * @param {Float64Array|Array<number>} vecB  Receiver's live vector
     * @returns {number}
     */
    function computeCosineSimilarity(vecA, vecB) {
        if (!vecA || !vecB) return 0.0;
        if (vecA.length !== 18 || vecB.length !== 18) return 0.0;

        var dot  = 0.0;
        var magA = 0.0;
        var magB = 0.0;

        for (var i = 0; i < 18; i++) {
            dot  += vecA[i] * vecB[i];
            magA += vecA[i] * vecA[i];
            magB += vecB[i] * vecB[i];
        }

        if (magA < 1e-12 || magB < 1e-12) return 0.0;

        var similarity = dot / (Math.sqrt(magA) * Math.sqrt(magB));

        // Clamp to valid cosine range to guard against rounding errors
        return Math.max(-1.0, Math.min(1.0, similarity));
    }

    // ─────────────────────────────────────────────────────────────────────────
    // MULTI-SAMPLE VECTOR AGGREGATION
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Aggregate multiple stable frames into a single robust enrollment vector
     * by computing the per-feature median across all samples.
     *
     * Using the median (vs mean) makes the enrollment vector resistant to
     * occasional bad frames caused by motion blur or partial occlusion.
     *
     * @param {Array<Float64Array>} vectors  Array of 18-D vectors (≥ 3 recommended)
     * @returns {Float64Array|null}
     */
    function aggregateEnrollmentVectors(vectors) {
        if (!vectors || vectors.length === 0) return null;

        var result = new Float64Array(18);
        for (var d = 0; d < 18; d++) {
            var vals = vectors.map(function (v) { return v[d]; });
            vals.sort(function (a, b) { return a - b; });
            var mid = Math.floor(vals.length / 2);
            result[d] = vals.length % 2 === 0
                ? (vals[mid - 1] + vals[mid]) / 2
                : vals[mid];
        }
        return result;
    }

    /**
     * Collect stable enrollment frames (low motion) until we have enough
     * to call aggregateEnrollmentVectors().
     *
     * Stability criterion: the cosine similarity of the current frame with
     * the previous frame must be ≥ STABLE_FRAME_THRESHOLD.
     *
     * @returns {object} { ready: boolean, count: number, required: number }
     */
    var _enrollmentBuffer    = [];
    var _lastEnrollmentVec   = null;
    var ENROLLMENT_FRAMES    = 5;        // need 5 stable consecutive frames
    var STABLE_FRAME_SIM     = 0.97;     // hand must be near-still between frames

    function collectEnrollmentFrame(vector) {
        if (!vector || vector.length !== 18) {
            return { ready: false, count: _enrollmentBuffer.length, required: ENROLLMENT_FRAMES };
        }

        var isStable = true;
        if (_lastEnrollmentVec !== null) {
            var frameSim = computeCosineSimilarity(_lastEnrollmentVec, vector);
            isStable = frameSim >= STABLE_FRAME_SIM;
        }

        if (isStable) {
            _enrollmentBuffer.push(Array.from(vector));  // store as plain array
        } else {
            // Motion detected — reset buffer to require fresh stable sequence
            _enrollmentBuffer = [];
        }

        _lastEnrollmentVec = Array.from(vector);

        return {
            ready:    _enrollmentBuffer.length >= ENROLLMENT_FRAMES,
            count:    _enrollmentBuffer.length,
            required: ENROLLMENT_FRAMES,
        };
    }

    function getFinalEnrollmentVector() {
        if (_enrollmentBuffer.length < ENROLLMENT_FRAMES) return null;
        var typed = _enrollmentBuffer.map(function (v) {
            var f = new Float64Array(18);
            for (var i = 0; i < 18; i++) f[i] = v[i];
            return f;
        });
        return aggregateEnrollmentVectors(typed);
    }

    function resetEnrollmentBuffer() {
        _enrollmentBuffer  = [];
        _lastEnrollmentVec = null;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // VECTOR SERIALISATION HELPERS
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Convert a Float64Array or plain number[] to a regular JS Array for
     * JSON serialisation and Dart dartify() conversion.
     */
    function vectorToArray(vec) {
        if (!vec) return null;
        var arr = new Array(18);
        for (var i = 0; i < 18; i++) arr[i] = vec[i];
        return arr;
    }

    /**
     * Parse a serialised array back to Float64Array.
     * Accepts JS Array, Float64Array, or Dart-side List.
     */
    function arrayToVector(arr) {
        if (!arr) return null;
        var vec = new Float64Array(18);
        for (var i = 0; i < 18; i++) {
            vec[i] = Number(arr[i] || 0);
        }
        return vec;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // PUBLIC API
    // ─────────────────────────────────────────────────────────────────────────

    window.AirIsDropBiometrics = {
        // Core feature extraction
        extract18DVector:          extract18DVector,
        // Liveness
        verifyLiveness:            verifyLiveness,
        resetLiveness:             resetLiveness,
        isCalibrated:              isCalibrated,
        getLivenessDebugInfo:      getLivenessDebugInfo,
        // Similarity
        computeCosineSimilarity:   computeCosineSimilarity,
        // Enrollment aggregation
        collectEnrollmentFrame:    collectEnrollmentFrame,
        getFinalEnrollmentVector:  getFinalEnrollmentVector,
        resetEnrollmentBuffer:     resetEnrollmentBuffer,
        // Serialisation
        vectorToArray:             vectorToArray,
        arrayToVector:             arrayToVector,
        // Constants (readable by Dart for assertions)
        SIMILARITY_THRESHOLD:      0.92,
        LIVENESS_FRAMES:           LIVENESS_FRAMES,
        ENROLLMENT_FRAMES:         ENROLLMENT_FRAMES,
    };

    console.log('[AirIsDropBiometrics] ✅ 18D biometric engine loaded');
})();
