class HandGestureFSM {
  constructor(onGestureChange) {
    this.currentState  = 'UNKNOWN';
    this.onGestureChange = onGestureChange;
    // BUG-041 FIX: Track previous state so we only fire the callback on a real transition.
    // Old code called setState('UNKNOWN') on EVERY frame with no hand — triggering the
    // onGestureChange callback at 30 FPS even when state never actually changed.
    this._prevState = null;
  }

  distance(p1, p2) {
    // BUG-042 FIX: Guard against undefined z coordinate.
    // MediaPipe occasionally omits the z property on web — without the fallback,
    // Math.hypot(dx, dy, NaN) returns NaN → avgDistance is NaN → all comparisons
    // are false → gesture always returns 'UNKNOWN' even for a fully open palm.
    const dx = p1.x - p2.x;
    const dy = p1.y - p2.y;
    const dz = (p1.z ?? 0) - (p2.z ?? 0);   // BUG-042 FIX: nullish coalesce for z
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  processLandmarks(landmarks) {
    if (!landmarks || landmarks.length < 21) {
      this.setState('UNKNOWN');
      return;
    }
    const wrist      = landmarks[0];
    const fingertips = [4, 8, 12, 16, 20].map(idx => landmarks[idx]);
    const avgDistance = fingertips.reduce((sum, tip) => sum + this.distance(wrist, tip), 0) / 5;

    let detectedState = 'UNKNOWN';
    if (avgDistance < 0.28)      detectedState = 'CLOSED_FIST';
    else if (avgDistance > 0.45) detectedState = 'OPEN_PALM';

    // BUG-041 FIX: Allow UNKNOWN → state transitions (old guard blocked them).
    // Old: `if (detectedState !== this.currentState && detectedState !== 'UNKNOWN')`
    // This prevented the FSM from ever transitioning BACK to UNKNOWN — once you reached
    // OPEN_PALM the state could never return to UNKNOWN when the hand left the frame.
    if (detectedState !== this.currentState) {
      this.setState(detectedState);
    }
  }

  setState(newState) {
    this.currentState = newState;
    // BUG-041 FIX: Only invoke callback on actual state changes, not on every frame.
    if (typeof this.onGestureChange === 'function' && newState !== this._prevState) {
      this.onGestureChange(newState);
    }
    this._prevState = newState;
  }
}
