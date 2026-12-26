/**
 * AirIsDrop — Shared Hand Gesture & Receiver Pipeline FSM
 *
 * Features:
 *   - Deterministic hysteresis thresholds (prevents jitter oscillation)
 *   - Consecutive hold-frame gating & optional handedness consistency
 *   - CLOSED_FIST -> OPEN_PALM release sequence tracking
 *   - ReceiverPipelineFSM: HIBERNATING -> WAITING_GESTURE -> STATUS_CHECK -> DECRYPT_READY
 */
class HandGestureFSM {
  constructor(onGestureChange, options = {}) {
    this.currentState = 'UNKNOWN';
    this.onGestureChange = onGestureChange;
    this._prevState = null;

    // Deterministic hysteresis thresholds
    this.closedEnter = options.closedEnter ?? 0.28;
    this.closedExit = options.closedExit ?? 0.32;
    this.openEnter = options.openEnter ?? 0.45;
    this.openExit = options.openExit ?? 0.40;

    // Hold-frame & handedness consistency
    this.minHoldFrames = Math.max(1, options.minHoldFrames ?? 1);
    this._candidateState = null;
    this._candidateFrames = 0;
    this.expectedHandedness = options.expectedHandedness || null;

    // CLOSED_FIST -> OPEN_PALM release latch
    this._sawClosedFist = false;
    this._releasePending = false;
    this.onReleaseSequence = typeof options.onReleaseSequence === 'function' ? options.onReleaseSequence : null;
  }

  distance(p1, p2) {
    const dx = p1.x - p2.x;
    const dy = p1.y - p2.y;
    const dz = (p1.z ?? 0) - (p2.z ?? 0);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  processLandmarks(landmarks, meta = {}) {
    if (!landmarks || landmarks.length < 21) {
      this._candidateState = null;
      this._candidateFrames = 0;
      this.setState('UNKNOWN');
      return;
    }

    if (this.expectedHandedness && meta.handedness &&
        String(meta.handedness).toLowerCase() !== String(this.expectedHandedness).toLowerCase()) {
      return;
    }

    const wrist = landmarks[0];
    const fingertips = [4, 8, 12, 16, 20].map(idx => landmarks[idx]);
    const avgDistance = fingertips.reduce((sum, tip) => sum + this.distance(wrist, tip), 0) / 5;

    let detectedState = 'UNKNOWN';
    if (this.currentState === 'CLOSED_FIST') {
      if (avgDistance <= this.closedExit) detectedState = 'CLOSED_FIST';
      else if (avgDistance > this.openEnter) detectedState = 'OPEN_PALM';
    } else if (this.currentState === 'OPEN_PALM') {
      if (avgDistance >= this.openExit) detectedState = 'OPEN_PALM';
      else if (avgDistance < this.closedEnter) detectedState = 'CLOSED_FIST';
    } else {
      if (avgDistance < this.closedEnter) detectedState = 'CLOSED_FIST';
      else if (avgDistance > this.openEnter) detectedState = 'OPEN_PALM';
    }

    if (detectedState === this._candidateState) {
      this._candidateFrames += 1;
    } else {
      this._candidateState = detectedState;
      this._candidateFrames = 1;
    }

    if (detectedState !== this.currentState && this._candidateFrames >= this.minHoldFrames) {
      this.setState(detectedState);
    }
  }

  setState(newState) {
    const prev = this.currentState;
    this.currentState = newState;

    if (newState === 'CLOSED_FIST') {
      this._sawClosedFist = true;
    } else if (newState === 'OPEN_PALM' && (prev === 'CLOSED_FIST' || this._sawClosedFist)) {
      this._sawClosedFist = false;
      this._releasePending = true;
      if (this.onReleaseSequence) {
        this.onReleaseSequence({ from: 'CLOSED_FIST', to: 'OPEN_PALM', at: Date.now() });
      }
    }

    if (typeof this.onGestureChange === 'function' && newState !== this._prevState) {
      this.onGestureChange(newState);
    }
    this._prevState = newState;
  }

  consumeReleaseSequence() {
    if (!this._releasePending) return false;
    this._releasePending = false;
    return true;
  }

  resetReleaseSequence() {
    this._sawClosedFist = false;
    this._releasePending = false;
  }
}

/**
 * Receiver-side transfer wait-gate FSM:
 *   HIBERNATING -> WAITING_GESTURE -> STATUS_CHECK -> DECRYPT_READY
 *   (or UNAUTHORIZED_BIOMETRIC / SESSION_EXPIRED on strict server rejection)
 */
class ReceiverPipelineFSM {
  constructor(onStateChange) {
    this.state = 'HIBERNATING';
    this.onStateChange = typeof onStateChange === 'function' ? onStateChange : null;
  }

  transition(nextState, detail = {}) {
    const prev = this.state;
    this.state = nextState;
    if (this.onStateChange && prev !== nextState) {
      this.onStateChange(nextState, prev, detail);
    }
    return nextState;
  }

  getRecommendedPollMs(isDocumentHidden) {
    if (this.state === 'HIBERNATING') {
      return isDocumentHidden ? 15000 : 2500;
    }
    if (this.state === 'WAITING_GESTURE') return 4000;
    return 0;
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { HandGestureFSM, ReceiverPipelineFSM };
} else if (typeof window !== 'undefined') {
  window.HandGestureFSM = HandGestureFSM;
  window.ReceiverPipelineFSM = ReceiverPipelineFSM;
}
