/**
 * ============================================================
 * Hand Landmark Normalization Utility (Server-side Mirror)
 * ============================================================
 *
 * Mirrors the scale-invariant normalization from frontend hand_tracking.js
 * for consistent biometric matching across all data flows.
 *
 * PART 1A-1: Scale-Invariant 21-Point Accuracy
 * Normalize all 21 MediaPipe landmarks relative to the wrist (landmark[0])
 * and scale by palm reference distance (distance landmark[0] → landmark[9])
 * so detection accuracy is identical on both close laptop webcams and
 * mobile rear cameras.
 * ============================================================
 */

'use strict';

/**
 * Calculate Euclidean distance between two 3D points
 */
function distance(a, b) {
  if (!a || !b) return 0;
  return Math.sqrt(
    (a.x - b.x) ** 2 +
    (a.y - b.y) ** 2 +
    ((a.z || 0) - (b.z || 0)) ** 2
  );
}

/**
 * PART 1A-1: Scale-Invariant 21-Point Normalization
 *
 * Normalize all 21 MediaPipe landmarks relative to wrist (landmark[0]) and palm
 * reference distance (landmark[0] → landmark[9]) so detection accuracy holds
 * across laptop webcams and mobile rear cameras at different distances.
 *
 * ALGORITHM:
 * 1. Extract wrist position (landmark[0]) as origin
 * 2. Calculate palm scale = distance(wrist, middle_mcp[9])
 * 3. For each landmark: subtract wrist, divide by palm scale
 * 4. Result: normalized coordinates bounded ~[-1, 1] regardless of hand distance
 *
 * INPUT: landmarks = [{ x, y, z }, ...] (21 points from MediaPipe Hands)
 * OUTPUT: normalized = [{ x, y, z }, ...] (scale-invariant, wrist-centered)
 */
function normalizeHandLandmarks(landmarks) {
  if (!landmarks || !Array.isArray(landmarks) || landmarks.length < 21) {
    console.warn('[hand-normalization] Invalid landmark array length:', landmarks?.length);
    return landmarks; // Graceful fallback
  }

  try {
    // Support both {x, y, z} objects (MediaPipe) and [x, y, z] arrays (stored DB JSON)
    const pts = landmarks.map(p =>
      Array.isArray(p) ? { x: p[0], y: p[1], z: p[2] || 0 } : p
    );

    // Wrist position (landmark 0)
    const wrist = pts[0];
    if (!wrist || wrist.x === undefined || wrist.y === undefined) {
      console.warn('[hand-normalization] Invalid wrist landmark');
      return landmarks; // Fallback
    }

    // Palm scale: distance from wrist (0) to middle MCP (9)
    const middleMcp = pts[9];
    if (!middleMcp || middleMcp.x === undefined || middleMcp.y === undefined) {
      console.warn('[hand-normalization] Invalid middle MCP landmark');
      return landmarks; // Fallback
    }

    const palmScale = distance(wrist, middleMcp);
    if (palmScale < 0.001) {
      const normErr = new Error(
        'INVALID_HAND_SCALE: palmScale=' + palmScale +
        '. Hand may be too far, partially occluded, or in low light.' +
        ' Ask the user to move closer and ensure adequate lighting.'
      );
      normErr.code = 'INVALID_HAND_SCALE';
      normErr.palmScale = palmScale;
      throw normErr;
    }

    // Continue with normalized pts
    landmarks = pts;

    // Normalize: translate to wrist origin, scale by palm distance
    const normalized = landmarks.map((landmark, idx) => {
      if (!landmark || landmark.x === undefined || landmark.y === undefined) {
        console.warn('[hand-normalization] Invalid landmark at index', idx);
        return landmark; // Preserve invalid landmarks as-is
      }

      return {
        x: (landmark.x - wrist.x) / palmScale,
        y: (landmark.y - wrist.y) / palmScale,
        z: ((landmark.z || 0) - (wrist.z || 0)) / palmScale,
        visibility: landmark.visibility || 1.0
      };
    });

    return normalized;

  } catch (err) {
    console.error('[hand-normalization] Error normalizing landmarks:', err.message);
    return landmarks; // Fallback on any error
  }
}

/**
 * Verify that normalized landmarks are within expected bounds
 * Normalized coordinates should be roughly in range [-1, 1] after wrist-centering
 * and palm-scaling.
 */
function validateNormalizedLandmarks(landmarks) {
  if (!Array.isArray(landmarks) || landmarks.length !== 21) {
    return { valid: false, reason: 'Invalid landmark array length' };
  }

  const maxBound = 2.0; // Allow some slack beyond [-1, 1]

  for (let i = 0; i < landmarks.length; i++) {
    const lm = landmarks[i];
    if (!lm || lm.x === undefined || lm.y === undefined) {
      return { valid: false, reason: `Invalid landmark at index ${i}` };
    }

    if (Math.abs(lm.x) > maxBound || Math.abs(lm.y) > maxBound) {
      return { 
        valid: false, 
        reason: `Landmark ${i} out of bounds: x=${lm.x}, y=${lm.y}` 
      };
    }
  }

  return { valid: true };
}

/**
 * Validate 21-landmark geometry across BOTH Open Palm and Closed Fist states.
 * Rejects flat/generic/identical hands where open vs closed ratio does not match
 * real finger extension vs curl kinematics.
 */
function validateBiometricGeometry(openHand, closedFist) {
  if (!Array.isArray(openHand) || openHand.length !== 21 || !Array.isArray(closedFist) || closedFist.length !== 21) {
    return { valid: false, reason: 'Both openHand and closedFist must contain 21 landmarks.' };
  }
  let normOpen, normClosed;
  try {
    normOpen = normalizeHandLandmarks(openHand);
    normClosed = normalizeHandLandmarks(closedFist);
  } catch (e) {
    return { valid: false, reason: e.message || 'Hand scale normalization failed.' };
  }
  if (!Array.isArray(normOpen) || normOpen.length !== 21 || !Array.isArray(normClosed) || normClosed.length !== 21) {
    return { valid: false, reason: 'Failed to normalize 21 hand landmarks.' };
  }
  const wrist = { x: 0, y: 0, z: 0 };
  const tipIndices = [4, 8, 12, 16, 20];
  const openAvg = tipIndices.reduce((s, idx) => s + distance(wrist, normOpen[idx]), 0) / tipIndices.length;
  const closedAvg = tipIndices.reduce((s, idx) => s + distance(wrist, normClosed[idx]), 0) / tipIndices.length;

  if (!Number.isFinite(openAvg) || !Number.isFinite(closedAvg)) {
    return { valid: false, reason: 'Non-finite landmark geometry detected.' };
  }
  if (openAvg < 0.85) {
    return { valid: false, reason: 'Open hand pose does not show extended fingers.' };
  }
  if (openAvg <= closedAvg * 1.10) {
    return { valid: false, reason: 'Open palm and closed fist poses are too similar (invalid or generic hand).' };
  }
  return { valid: true, openAvg, closedAvg };
}

/**
 * Validate temporal liveness metadata to reject static photos/screenshots/printed images.
 */
function validateLivenessMeta(livenessMeta, required = false) {
  if (!livenessMeta) {
    if (required) {
      return { valid: false, reason: 'Live temporal hand motion is required (static images rejected).' };
    }
    return { valid: true };
  }
  const frameCount = Number(livenessMeta.frameCount || 0);
  const temporalDelta = Number(livenessMeta.temporalDelta || 0);
  const zVariance = Number(livenessMeta.zVariance || 0);
  if (frameCount < 3 || (!Number.isFinite(temporalDelta) && !Number.isFinite(zVariance)) || (temporalDelta <= 0.0005 && zVariance <= 0.0001)) {
    return { valid: false, reason: 'Static photo or zero-motion spoof detected — live hand movement required.' };
  }
  return { valid: true };
}

function _angleBetween(a, b, c) {
  const v1x = a.x - b.x, v1y = a.y - b.y, v1z = (a.z || 0) - (b.z || 0);
  const v2x = c.x - b.x, v2y = c.y - b.y, v2z = (c.z || 0) - (b.z || 0);
  const dot = v1x * v2x + v1y * v2y + v1z * v2z;
  const m1 = Math.sqrt(v1x * v1x + v1y * v1y + v1z * v1z);
  const m2 = Math.sqrt(v2x * v2x + v2y * v2y + v2z * v2z);
  if (m1 < 1e-6 || m2 < 1e-6) return 0;
  return Number(Math.acos(Math.max(-1, Math.min(1, dot / (m1 * m2)))).toFixed(4));
}

/**
 * Extract canonical, scale/translation-invariant geometry descriptors:
 * bounding span, palm width/area ratio, per-finger lengths/heights,
 * joint/finger alignment angles, and palm/crease line descriptors.
 */
function extractHandGeometryFeatures(openHand, closedFist) {
  const normOpen = normalizeHandLandmarks(openHand);
  const normClosed = normalizeHandLandmarks(closedFist);
  const xs = normOpen.map((p) => p.x);
  const ys = normOpen.map((p) => p.y);
  const boundingSpan = {
    width: Number((Math.max(...xs) - Math.min(...xs)).toFixed(4)),
    height: Number((Math.max(...ys) - Math.min(...ys)).toFixed(4)),
  };
  const palmWidth = Number(distance(normOpen[5], normOpen[17]).toFixed(4));
  const palmLength = Number(distance(normOpen[0], normOpen[9]).toFixed(4));
  const palmAreaRatio = Number((palmWidth * palmLength).toFixed(4));
  const fingers = {
    thumb: Number(distance(normOpen[1], normOpen[4]).toFixed(4)),
    index: Number(distance(normOpen[5], normOpen[8]).toFixed(4)),
    middle: Number(distance(normOpen[9], normOpen[12]).toFixed(4)),
    ring: Number(distance(normOpen[13], normOpen[16]).toFixed(4)),
    pinky: Number(distance(normOpen[17], normOpen[20]).toFixed(4)),
  };
  const jointAngles = {
    indexPip: _angleBetween(normOpen[5], normOpen[6], normOpen[8]),
    middlePip: _angleBetween(normOpen[9], normOpen[10], normOpen[12]),
    ringPip: _angleBetween(normOpen[13], normOpen[14], normOpen[16]),
    pinkyPip: _angleBetween(normOpen[17], normOpen[18], normOpen[20]),
  };
  const palmCreaseDescriptors = {
    thenarSpan: Number(distance(normOpen[0], normOpen[5]).toFixed(4)),
    hypothenarSpan: Number(distance(normOpen[0], normOpen[17]).toFixed(4)),
    distalCreaseRatio: Number((palmWidth / Math.max(0.001, boundingSpan.height)).toFixed(4)),
    curlDeltaMiddle: Number((distance(normOpen[0], normOpen[12]) - distance(normClosed[0], normClosed[12])).toFixed(4)),
  };
  return { boundingSpan, palmWidth, palmAreaRatio, fingers, jointAngles, palmCreaseDescriptors };
}

/**
 * Compute server-keyed HMAC-SHA256 fingerprint for cross-account duplicate hand locking.
 */
function computeGeometryFingerprint(features, secret = undefined) {
  const crypto = require('crypto');
  const resolvedSecret = secret !== undefined ? secret : (process.env.BIOMETRIC_HMAC_SECRET || process.env.JWT_SECRET);
  if (!resolvedSecret && process.env.NODE_ENV === 'production') {
    const err = new Error('BIOMETRIC_HMAC_SECRET_MISSING: BIOMETRIC_HMAC_SECRET or JWT_SECRET required in production.');
    err.code = 'BIOMETRIC_HMAC_SECRET_MISSING';
    throw err;
  }
  const effectiveSecret = resolvedSecret || 'airisdrop-hand-fp-key';
  const quant = (n) => Math.round(Number(n || 0) * 50) / 50; // 0.02 bucket for minor jitter stability
  const canonical = JSON.stringify({
    bw: quant(features?.boundingSpan?.width),
    bh: quant(features?.boundingSpan?.height),
    pw: quant(features?.palmWidth),
    pa: quant(features?.palmAreaRatio),
    f: [
      quant(features?.fingers?.thumb),
      quant(features?.fingers?.index),
      quant(features?.fingers?.middle),
      quant(features?.fingers?.ring),
      quant(features?.fingers?.pinky),
    ],
    a: [
      quant(features?.jointAngles?.indexPip),
      quant(features?.jointAngles?.middlePip),
      quant(features?.jointAngles?.ringPip),
      quant(features?.jointAngles?.pinkyPip),
    ],
    c: [
      quant(features?.palmCreaseDescriptors?.thenarSpan),
      quant(features?.palmCreaseDescriptors?.hypothenarSpan),
      quant(features?.palmCreaseDescriptors?.distalCreaseRatio),
    ],
  });
  return crypto.createHmac('sha256', String(effectiveSecret)).update(canonical).digest('hex');
}

function _median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Compute a normalized coordinate-wise median/centroid template from 3-5 frames
 * captured across neutral open and slight finger-spread poses.
 */
function computeMedianCentroidTemplate(frames) {
  if (!Array.isArray(frames) || frames.length === 0) return null;
  const validFrames = frames
    .filter((f) => Array.isArray(f) && f.length === 21)
    .map((f) => normalizeHandLandmarks(f));
  if (validFrames.length === 0) return null;
  return Array.from({ length: 21 }, (_, idx) => ({
    x: Number(_median(validFrames.map((f) => f[idx].x)).toFixed(8)),
    y: Number(_median(validFrames.map((f) => f[idx].y)).toFixed(8)),
    z: Number(_median(validFrames.map((f) => f[idx].z || 0)).toFixed(8)),
  }));
}

/**
 * Pose-invariant weighted hand geometry similarity:
 * - High weight: bone-length ratios (MCP-PIP-DIP-TIP), palm width/height & knuckle alignment
 * - Low / abduction-tolerant weight: thumb abduction & thumb-tip distance
 */
function compareWeightedHandGeometry(liveLandmarks, registeredLandmarks) {
  if (!Array.isArray(liveLandmarks) || liveLandmarks.length !== 21 ||
      !Array.isArray(registeredLandmarks) || registeredLandmarks.length !== 21) {
    return { similarity: NaN, thumbOnlyDrift: false, coreBoneScore: NaN };
  }
  const a = normalizeHandLandmarks(liveLandmarks);
  const b = normalizeHandLandmarks(registeredLandmarks);

  const features = [
    // Core palm & knuckle alignment (high weight)
    { w: 2.0, va: distance(a[5], a[17]), vb: distance(b[5], b[17]), isThumb: false },
    { w: 2.0, va: distance(a[0], a[9]),  vb: distance(b[0], b[9]),  isThumb: false },
    { w: 1.8, va: distance(a[5], a[9]),  vb: distance(b[5], b[9]),  isThumb: false },
    { w: 1.8, va: distance(a[9], a[13]), vb: distance(b[9], b[13]), isThumb: false },
    { w: 1.8, va: distance(a[13], a[17]), vb: distance(b[13], b[17]), isThumb: false },
    // Per-finger bone-length ratios (high weight)
    { w: 2.0, va: distance(a[5], a[6]),  vb: distance(b[5], b[6]),  isThumb: false },
    { w: 2.0, va: distance(a[6], a[8]),  vb: distance(b[6], b[8]),  isThumb: false },
    { w: 2.0, va: distance(a[9], a[10]), vb: distance(b[9], b[10]), isThumb: false },
    { w: 2.0, va: distance(a[10], a[12]), vb: distance(b[10], b[12]), isThumb: false },
    { w: 2.0, va: distance(a[13], a[14]), vb: distance(b[13], b[14]), isThumb: false },
    { w: 2.0, va: distance(a[14], a[16]), vb: distance(b[14], b[16]), isThumb: false },
    { w: 2.0, va: distance(a[17], a[18]), vb: distance(b[17], b[18]), isThumb: false },
    { w: 2.0, va: distance(a[18], a[20]), vb: distance(b[18], b[20]), isThumb: false },
    // Thumb abduction / tip (low weight — tolerant to tucked vs extended pose)
    { w: 0.35, va: distance(a[1], a[4]), vb: distance(b[1], b[4]), isThumb: true },
    { w: 0.30, va: distance(a[4], a[5]), vb: distance(b[4], b[5]), isThumb: true },
    { w: 0.25, va: distance(a[0], a[4]), vb: distance(b[0], b[4]), isThumb: true },
  ];

  let totalW = 0, weightedErr = 0, coreW = 0, coreErr = 0, thumbW = 0, thumbErr = 0;
  for (const f of features) {
    const scale = Math.max(0.15, f.va, f.vb);
    const relErr = Math.min(1, Math.abs(f.va - f.vb) / scale);
    totalW += f.w;
    weightedErr += f.w * relErr;
    if (f.isThumb) { thumbW += f.w; thumbErr += f.w * relErr; }
    else { coreW += f.w; coreErr += f.w * relErr; }
  }
  const similarity = Math.max(0, Math.min(1, 1 - (weightedErr / Math.max(1e-6, totalW))));
  const coreBoneScore = Math.max(0, Math.min(1, 1 - (coreErr / Math.max(1e-6, coreW))));
  const thumbScore = Math.max(0, Math.min(1, 1 - (thumbErr / Math.max(1e-6, thumbW))));
  const thumbOnlyDrift = coreBoneScore >= 0.85 && thumbScore < 0.70;
  return {
    similarity: Number(similarity.toFixed(4)),
    coreBoneScore: Number(coreBoneScore.toFixed(4)),
    thumbScore: Number(thumbScore.toFixed(4)),
    thumbOnlyDrift,
  };
}

/**
 * Reason-split threshold classifier separating legitimate pose ambiguity
 * (LOW_CONFIDENCE_POSE) from true identity mismatch (WRONG_USER_HAND).
 */
function classifyMatchReason(similarity, { threshold = 0.85, lowConfFloor = 0.72, detectionConfidence = 1 } = {}) {
  if (!Number.isFinite(similarity)) return 'LOW_CONFIDENCE_POSE';
  if (Number.isFinite(detectionConfidence) && detectionConfidence < 0.55) return 'LOW_CONFIDENCE_POSE';
  if (similarity >= threshold) return 'MATCH';
  if (similarity >= lowConfFloor) return 'LOW_CONFIDENCE_POSE';
  return 'WRONG_USER_HAND';
}

module.exports = {
  normalizeHandLandmarks,
  validateNormalizedLandmarks,
  validateBiometricGeometry,
  validateLivenessMeta,
  extractHandGeometryFeatures,
  computeGeometryFingerprint,
  computeMedianCentroidTemplate,
  compareWeightedHandGeometry,
  classifyMatchReason,
  distance,
};
