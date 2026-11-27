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

module.exports = {
  normalizeHandLandmarks,
  validateNormalizedLandmarks,
  distance,
};
