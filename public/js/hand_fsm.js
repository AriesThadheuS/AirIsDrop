class HandGestureFSM {
  constructor(onGestureChange) {
    this.currentState = 'UNKNOWN';
    this.onGestureChange = onGestureChange;
  }
  distance(p1, p2) {
    return Math.hypot(p1.x - p2.x, p1.y - p2.y, p1.z - p2.z);
  }
  processLandmarks(landmarks) {
    if (!landmarks || landmarks.length < 21) {
      this.setState('UNKNOWN');
      return;
    }
    const wrist = landmarks[0];
    const fingertips = [4, 8, 12, 16, 20].map(idx => landmarks[idx]);
    const avgDistance = fingertips.reduce((sum, tip) => sum + this.distance(wrist, tip), 0) / 5;
    let detectedState = 'UNKNOWN';
    if (avgDistance < 0.28) detectedState = 'CLOSED_FIST';
    else if (avgDistance > 0.45) detectedState = 'OPEN_PALM';
    if (detectedState !== this.currentState && detectedState !== 'UNKNOWN') {
      this.setState(detectedState);
    }
  }
  setState(newState) {
    this.currentState = newState;
    if (typeof this.onGestureChange === 'function') this.onGestureChange(newState);
  }
}
