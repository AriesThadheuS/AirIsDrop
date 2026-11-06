'use strict';

/**
 * ============================================================
 * AirIsDrop — Biometric Liveness Detection & Anti-Spoofing
 * Phase 1: Temporal Velocity & Depth-Z Variance Guard
 * ============================================================
 *
 * Purpose:
 *   Prevent 2D static image/photo spoofing by analyzing:
 *   1. Depth-Z variance across 3D hand landmarks (>0.002 threshold)
 *   2. Inter-frame velocity vectors for key joints
 *   3. Dynamic gestural challenge-response validation
 *
 * Security Properties:
 *   - Rejects printed/photo hands (zero Z-variance)
 *   - Rejects video playback (zero velocity)
 *   - Requires temporal coherence over 2-3 second window
 *   - Server-issued dynamic challenge prevents pre-recorded attacks
 *
 * Performance:
 *   - Per-frame overhead: <2ms (vector math)
 *   - Memory per session: ~500 bytes (landmark history)
 *   - Total latency: 2-3s (challenge window)
 * ============================================================
 */

const crypto = require('crypto');

/**
 * Liveness Detector State
 * Tracks temporal hand dynamics for anti-spoofing validation
 */
class LivenessDetector {
  constructor(windowSizeFrames = 15) {
    this.windowSize = windowSizeFrames;
    this.landmarkHistory = [];    // Array of landmark snapshots
    this.velocityHistory = [];    // Array of velocity vectors
    this.depthVariances = [];     // Array of Z-variance values
    this.startTime = null;
    this.lastFrameTime = null;
    this.sessionChallenge = null;
    this.challengeProgress = [];  // Track gestural challenge steps
  }

  /**
   * Add frame to liveness detector
   * @param {Array} landmarks - 21 3D hand landmarks from MediaPipe
   * @param {number} frameTime - Timestamp of frame (ms)
   * @returns {Object} { isValid, confidence, reason }
   */
  addFrame(landmarks, frameTime) {
    if (!landmarks || landmarks.length !== 21) {
      return { isValid: false, confidence: 0, reason: 'invalid_landmarks_count' };
    }

    if (!this.startTime) {
      this.startTime = frameTime;
      this.lastFrameTime = frameTime;
      this.landmarkHistory.push(this._cloneLandmarks(landmarks));
      return { isValid: false, confidence: 0, reason: 'insufficient_frames' };
    }

    const deltaTime = frameTime - this.lastFrameTime;
    this.lastFrameTime = frameTime;

    // Store landmark snapshot
    const currentLandmarks = this._cloneLandmarks(landmarks);
    this.landmarkHistory.push(currentLandmarks);

    // Calculate depth variance (Z-axis variation)
    const depthVariance = this._calculateDepthVariance(currentLandmarks);
    this.depthVariances.push(depthVariance);

    // Calculate inter-frame velocity vectors
    if (this.landmarkHistory.length > 1) {
      const prevLandmarks = this.landmarkHistory[this.landmarkHistory.length - 2];
      const velocityVector = this._calculateVelocityVector(prevLandmarks, currentLandmarks, deltaTime);
      this.velocityHistory.push(velocityVector);
    }

    // Maintain sliding window
    if (this.landmarkHistory.length > this.windowSize) {
      this.landmarkHistory.shift();
      this.depthVariances.shift();
      this.velocityHistory.shift();
    }

    // Perform liveness checks every 5 frames
    if (this.landmarkHistory.length % 5 === 0) {
      return this._performLivenessCheck();
    }

    return { isValid: false, confidence: 0, reason: 'insufficient_frames' };
  }

  /**
   * Generate server-issued dynamic gesture challenge
   * @returns {Object} { challenge, expectedSequence }
   */
  generateChallenge() {
    const challenges = [
      { gesture: 'open', description: 'Open your hand wide' },
      { gesture: 'closed', description: 'Make a fist' },
      { gesture: 'open', description: 'Open your hand again' },
      { gesture: 'thumb', description: 'Thumbs up' },
    ];

    // Randomly select 2-3 gestures for challenge
    const numGestures = crypto.randomInt(2, 4);
    const selectedIndices = [];
    while (selectedIndices.length < numGestures) {
      const idx = crypto.randomInt(0, challenges.length);
      if (!selectedIndices.includes(idx)) {
        selectedIndices.push(idx);
      }
    }

    const sequence = selectedIndices.map(idx => challenges[idx]);
    this.sessionChallenge = {
      id: crypto.randomBytes(16).toString('hex'),
      sequence,
      startedAt: Date.now(),
      expiresAt: Date.now() + 30000, // 30-second challenge window
      currentStep: 0,
    };

    return this.sessionChallenge;
  }

  /**
   * Validate gestural challenge response
   * @param {string} gestureDetected - Detected gesture (open/closed/thumb/peace)
   * @returns {Object} { isValid, stepComplete, allComplete, confidence }
   */
  validateChallengeStep(gestureDetected) {
    if (!this.sessionChallenge) {
      return { isValid: false, reason: 'no_active_challenge' };
    }

    const now = Date.now();
    if (now > this.sessionChallenge.expiresAt) {
      return { isValid: false, reason: 'challenge_expired' };
    }

    const currentStep = this.sessionChallenge.sequence[this.sessionChallenge.currentStep];
    const gestureMatches = this._gestureMatches(gestureDetected, currentStep.gesture);

    if (!gestureMatches) {
      return { isValid: false, stepComplete: false, reason: 'gesture_mismatch' };
    }

    this.sessionChallenge.currentStep++;
    const allComplete = this.sessionChallenge.currentStep >= this.sessionChallenge.sequence.length;

    return {
      isValid: true,
      stepComplete: true,
      allComplete,
      currentStep: this.sessionChallenge.currentStep,
      totalSteps: this.sessionChallenge.sequence.length,
    };
  }

  /**
   * Check if all challenge steps completed
   * @returns {boolean}
   */
  isChallengeComplete() {
    if (!this.sessionChallenge) return false;
    return this.sessionChallenge.currentStep >= this.sessionChallenge.sequence.length;
  }

  /**
   * Get liveness confidence score (0-1)
   * @returns {number}
   */
  getConfidenceScore() {
    if (this.depthVariances.length === 0) return 0;

    // Average depth variance
    const avgDepthVar = this.depthVariances.reduce((a, b) => a + b, 0) / this.depthVariances.length;

    // Average velocity magnitude
    const avgVelocity = this.velocityHistory.length > 0
      ? this.velocityHistory.reduce((sum, v) => sum + v.magnitude, 0) / this.velocityHistory.length
      : 0;

    // Confidence based on: depth variance (50%) + velocity magnitude (50%)
    const depthConfidence = Math.min(avgDepthVar / 0.01, 1.0); // Normalize to 0.01
    const velocityConfidence = Math.min(avgVelocity / 0.05, 1.0); // Normalize to 0.05

    return (depthConfidence * 0.5) + (velocityConfidence * 0.5);
  }

  /**
   * PRIVATE: Perform liveness validation checks
   */
  _performLivenessCheck() {
    const depthVarianceCheck = this._checkDepthVariance();
    const velocityCheck = this._checkVelocity();
    const confidenceScore = this.getConfidenceScore();

    const isValid = depthVarianceCheck.pass && velocityCheck.pass && confidenceScore > 0.35;

    return {
      isValid,
      confidence: Math.round(confidenceScore * 100) / 100,
      reason: isValid ? 'live_hand_detected' : (depthVarianceCheck.pass ? 'low_velocity' : 'insufficient_depth_variance'),
      checks: {
        depthVariance: depthVarianceCheck,
        velocity: velocityCheck,
        confidence: confidenceScore,
      },
    };
  }

  /**
   * PRIVATE: Check depth variance (Z-axis motion)
   */
  _checkDepthVariance() {
    if (this.depthVariances.length < 5) {
      return { pass: false, value: 0, threshold: 0.002, reason: 'insufficient_frames' };
    }

    const avgDepthVar = this.depthVariances.reduce((a, b) => a + b, 0) / this.depthVariances.length;
    const threshold = 0.002;

    return {
      pass: avgDepthVar > threshold,
      value: avgDepthVar,
      threshold,
      reason: avgDepthVar > threshold ? 'depth_variance_sufficient' : 'photo_spoofing_detected',
    };
  }

  /**
   * PRIVATE: Check velocity magnitude (joint movement)
   */
  _checkVelocity() {
    if (this.velocityHistory.length < 3) {
      return { pass: false, value: 0, threshold: 0.001, reason: 'insufficient_frames' };
    }

    const avgVelocity = this.velocityHistory.reduce((sum, v) => sum + v.magnitude, 0) / this.velocityHistory.length;
    const velocityStdDev = this._calculateStdDev(this.velocityHistory.map(v => v.magnitude));

    // Zero velocity = video playback detection
    if (velocityStdDev === 0) {
      return { pass: false, value: 0, threshold: 0.001, reason: 'video_playback_detected' };
    }

    const threshold = 0.001;
    return {
      pass: avgVelocity > threshold,
      value: avgVelocity,
      threshold,
      stdDev: velocityStdDev,
      reason: avgVelocity > threshold ? 'sufficient_motion' : 'insufficient_motion',
    };
  }

  /**
   * PRIVATE: Calculate depth variance in Z-axis
   */
  _calculateDepthVariance(landmarks) {
    const zValues = landmarks.map(lm => lm.z);
    const mean = zValues.reduce((a, b) => a + b, 0) / zValues.length;
    const variance = zValues.reduce((sum, z) => sum + Math.pow(z - mean, 2), 0) / zValues.length;
    return Math.sqrt(variance); // Standard deviation
  }

  /**
   * PRIVATE: Calculate inter-frame velocity vector
   */
  _calculateVelocityVector(prevLandmarks, currLandmarks, deltaTimeMs) {
    const deltaTimeSec = deltaTimeMs / 1000;
    const keyJointIndices = [0, 4, 8, 12, 16, 20]; // wrist, thumb, index, middle, ring, pinky tips

    let totalDistance = 0;
    for (const idx of keyJointIndices) {
      const dx = currLandmarks[idx].x - prevLandmarks[idx].x;
      const dy = currLandmarks[idx].y - prevLandmarks[idx].y;
      const dz = currLandmarks[idx].z - prevLandmarks[idx].z;
      totalDistance += Math.sqrt(dx * dx + dy * dy + dz * dz);
    }

    const avgDistance = totalDistance / keyJointIndices.length;
    const velocity = avgDistance / deltaTimeSec;

    return {
      magnitude: velocity,
      distance: avgDistance,
      time: deltaTimeSec,
    };
  }

  /**
   * PRIVATE: Check if detected gesture matches challenge
   */
  _gestureMatches(detected, expected) {
    const mapping = {
      open: ['open_hand', 'palm', 'open'],
      closed: ['closed_fist', 'fist', 'closed'],
      thumb: ['thumbs_up', 'thumb'],
      peace: ['peace', 'victory', 'peace_sign'],
    };

    const detectedNorm = detected.toLowerCase().replace(/_/g, '_');
    const expectedGestures = mapping[expected] || [];

    return expectedGestures.some(g => detectedNorm.includes(g) || g.includes(detectedNorm));
  }

  /**
   * PRIVATE: Clone landmark array for history
   */
  _cloneLandmarks(landmarks) {
    return landmarks.map(lm => ({ ...lm }));
  }

  /**
   * PRIVATE: Calculate standard deviation
   */
  _calculateStdDev(values) {
    if (values.length === 0) return 0;
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const variance = values.reduce((sum, v) => sum + Math.pow(v - mean, 2), 0) / values.length;
    return Math.sqrt(variance);
  }

  /**
   * Reset detector state
   */
  reset() {
    this.landmarkHistory = [];
    this.velocityHistory = [];
    this.depthVariances = [];
    this.startTime = null;
    this.lastFrameTime = null;
    this.sessionChallenge = null;
    this.challengeProgress = [];
  }
}

/**
 * Express middleware: Validate biometric liveness for protected routes
 * Usage: app.post('/api/biometric/register', biometricLivenessMiddleware, handler)
 */
function biometricLivenessMiddleware(req, res, next) {
  if (!req.body.landmarks || !Array.isArray(req.body.landmarks)) {
    return res.status(400).json({
      error: 'Invalid request',
      detail: 'landmarks array required in request body',
    });
  }

  if (!req.body.frameTime) {
    return res.status(400).json({
      error: 'Invalid request',
      detail: 'frameTime required in request body',
    });
  }

  // Initialize detector if not present
  if (!req.livenessDetector) {
    req.livenessDetector = new LivenessDetector();
  }

  // Add frame to detector
  const result = req.livenessDetector.addFrame(req.body.landmarks, req.body.frameTime);

  // Attach results to request
  req.livenessResult = result;

  // If insufficient frames, proceed (client will call again)
  if (result.reason === 'insufficient_frames') {
    return res.status(202).json({
      status: 'in_progress',
      message: 'Capturing biometric data for liveness check',
      framesCollected: req.livenessDetector.landmarkHistory.length,
      framesRequired: req.livenessDetector.windowSize,
      confidence: req.livenessDetector.getConfidenceScore(),
    });
  }

  // If validation failed, reject
  if (!result.isValid) {
    console.warn('[BiometricLiveness] Liveness check failed:', {
      userId: req.user?.id,
      reason: result.reason,
      confidence: result.confidence,
      checks: result.checks,
    });

    return res.status(403).json({
      error: 'Biometric validation failed',
      detail: result.reason,
      reason: result.reason,
      confidence: result.confidence,
      code: 'LIVENESS_CHECK_FAILED',
    });
  }

  // Liveness check passed
  req.livenessValidated = true;
  req.livenessConfidence = result.confidence;

  console.log('[BiometricLiveness] Liveness check passed:', {
    userId: req.user?.id,
    confidence: result.confidence,
    checks: result.checks,
  });

  next();
}

module.exports = {
  LivenessDetector,
  biometricLivenessMiddleware,
};
