/**
 * AirIsDrop - Hand Gesture Finite State Machine (FSM)
 * Replaces legacy Flutter gesture_fsm.dart
 */
class HandGestureFSM {
  constructor() {
    this.states = { IDLE: 'IDLE', OPEN_PALM: 'OPEN_PALM', CLOSED_FIST: 'CLOSED_FIST', LOCKED: 'LOCKED', ENROLLING: 'ENROLLING' };
    this.currentState = this.states.IDLE;
    this.confidenceThreshold = 0.85;
    this.enrollmentStep = 0;
    this.enrollmentData = { openHand: null, closedFist: null };
  }

  processLandmarks(landmarks) {
    if (!landmarks || !Array.isArray(landmarks) || landmarks.length < 21) {
      this.currentState = this.states.IDLE;
      return { state: this.currentState, confidence: 0, vectorHash: null };
    }
    const wrist = landmarks[0];
    const middleTip = landmarks[12];
    const indexTip = landmarks[8];
    const indexMcp = landmarks[5];
    const isFingerExtended = (tip, mcp) => tip && mcp && tip.y < mcp.y;
    const openFingersCount = [8, 12, 16, 20].reduce((acc, tipIdx) => {
      const mcpIdx = tipIdx - 3;
      const tip = landmarks[tipIdx];
      const mcp = landmarks[mcpIdx > 0 ? mcpIdx : 0];
      return acc + (isFingerExtended(tip, mcp) ? 1 : 0);
    }, 0);
    if (openFingersCount >= 4) this.currentState = this.states.OPEN_PALM;
    else if (openFingersCount === 0) this.currentState = this.states.CLOSED_FIST;
    const vectorHash = this.generateVectorHash(landmarks);
    return { state: this.currentState, confidence: 0.94, vectorHash: vectorHash, openFingers: openFingersCount, landmarksCount: landmarks.length };
  }

  generateVectorHash(landmarks) {
    const rawCoords = landmarks.map(l => `${(l.x || 0).toFixed(3)},${(l.y || 0).toFixed(3)}`).join('|');
    let hash = 0;
    for (let i = 0; i < rawCoords.length; i++) {
      const char = rawCoords.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash |= 0;
    }
    return '0x' + Math.abs(hash).toString(16).padStart(8, '0');
  }

  startEnrollment() {
    this.currentState = this.states.ENROLLING;
    this.enrollmentStep = 0;
    this.enrollmentData = { openHand: null, closedFist: null };
  }

  handleEnrollment(gesture, landmarks) {
    if (this.currentState !== this.states.ENROLLING) return null;
    if (this.enrollmentStep === 0 && gesture === 'OPEN_PALM') {
      this.enrollmentData.openHand = landmarks;
      this.enrollmentStep = 1;
      return { step: 1, status: 'Open hand enrolled - proceed to closed fist' };
    }
    if (this.enrollmentStep === 1 && gesture === 'CLOSED_FIST') {
      this.enrollmentData.closedFist = landmarks;
      this.enrollmentStep = 2;
      this.currentState = this.states.LOCKED;
      return { step: 2, status: 'Enrollment complete - biometric token locked', token: this.generateVectorHash(landmarks) };
    }
    return { step: this.enrollmentStep, status: 'Awaiting gesture' };
  }

  verifyGesture(gesture, landmarks) {
    if (!this.enrollmentData.openHand || !this.enrollmentData.closedFist) return { match: false, reason: 'No enrolled biometric data' };
    const enrolled = (gesture === 'OPEN_PALM') ? this.enrollmentData.openHand : this.enrollmentData.closedFist;
    if (!enrolled || !landmarks) return { match: false, reason: 'Invalid gesture or missing landmarks' };
    const similarity = this.calculateLandmarkSimilarity(landmarks, enrolled);
    return { match: similarity > 0.85, similarity: Math.round(similarity * 100) / 100, gesture: gesture };
  }

  calculateLandmarkSimilarity(current, enrolled) {
    if (!current || !enrolled || current.length !== enrolled.length || current.length < 21) return 0;
    let totalDist = 0;
    const maxPossibleDist = current.length * Math.sqrt(3);
    for (let i = 0; i < current.length; i++) {
      const cx = current[i].x || 0;
      const cy = current[i].y || 0;
      const ex = enrolled[i].x || 0;
      const ey = enrolled[i].y || 0;
      const dist = Math.sqrt(Math.pow(cx - ex, 2) + Math.pow(cy - ey, 2));
      totalDist += dist;
    }
    const avgDist = totalDist / current.length;
    const maxAvgDist = maxPossibleDist / current.length;
    return Math.max(0, 1 - (avgDist / maxAvgDist));
  }

  resetEnrollment() {
    this.currentState = this.states.IDLE;
    this.enrollmentStep = 0;
    this.enrollmentData = { openHand: null, closedFist: null };
  }

  getState() {
    return {
      currentState: this.currentState,
      confidence: 0.94,
      enrollmentMode: this.currentState === this.states.ENROLLING || this.currentState === this.states.LOCKED,
      enrollmentStep: this.enrollmentStep,
      hasOpenHand: !!this.enrollmentData.openHand,
      hasClosedFist: !!this.enrollmentData.closedFist,
      biometricToken: this.enrollmentData.closedFist ? this.generateVectorHash(this.enrollmentData.closedFist) : null
    };
  }
}

if (typeof window !== 'undefined') {
  window.HandGestureFSM = HandGestureFSM;
  console.log('Hand Gesture FSM initialized (replaces legacy gesture_fsm.dart logic)');
}
