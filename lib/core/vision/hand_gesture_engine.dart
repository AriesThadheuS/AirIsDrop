// ─────────────────────────────────────────────────────────────────────────────
// Hand Gesture Engine — Pure Dart Hand Detection Mathematics
// Platform-agnostic implementation of Python/OpenCV hand recognition algorithms
//
// Provides:
// 1. Open Hand Detection: Euclidean distance calculations, curl ratio thresholds
// 2. Grab/Fist Detection: Compression ratio analysis
// 3. Landmark Normalization: 3D coordinate serialization for cross-platform use
// ─────────────────────────────────────────────────────────────────────────────

import 'dart:math' as math;
import 'package:flutter/foundation.dart';
import '../normalization.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// HandGestureType — Enumeration of detected hand gestures
/// ─────────────────────────────────────────────────────────────────────────────
enum HandGestureType {
  open,        // Open palm (curl ratio > 1.35)
  grab,        // Grabbing gesture (curl ratio 1.15-1.35)
  fist,        // Closed fist (curl ratio < 1.15)
  unknown,     // Unable to determine or insufficient data
  transitioning, // Between states
}

/// ─────────────────────────────────────────────────────────────────────────────
/// HandGestureDetection — Detection result with confidence metrics
/// ─────────────────────────────────────────────────────────────────────────────
class HandGestureDetection {
  final HandGestureType gesture;
  final double confidence;      // 0.0-1.0
  final double curlRatio;       // For diagnostics
  final List<Landmark3D> landmarks; // All 21 landmarks
  final int frameId;            // Monotonic frame counter
  final DateTime timestamp;

  HandGestureDetection({
    required this.gesture,
    required this.confidence,
    required this.curlRatio,
    required this.landmarks,
    required this.frameId,
    DateTime? timestamp,
  }) : timestamp = timestamp ?? DateTime.now();

  /// Serialize to JSON for cloud transmission
  Map<String, dynamic> toJson() => {
    'gesture': gesture.name,
    'confidence': confidence,
    'curlRatio': curlRatio,
    'landmarks': landmarks.map((l) => l.toJson()).toList(),
    'frameId': frameId,
    'timestamp': timestamp.toIso8601String(),
  };

  @override
  String toString() =>
      'HandGestureDetection($gesture, conf=${confidence.toStringAsFixed(2)}, curl=${curlRatio.toStringAsFixed(2)})';
}

/// ─────────────────────────────────────────────────────────────────────────────
/// HandGestureEngine — Main gesture detection engine
/// ─────────────────────────────────────────────────────────────────────────────
class HandGestureEngine {
  // Thresholds (empirically derived from Python OpenCV training)
  static const double curlRatioOpenThreshold = 1.35;    // Curl ratio > 1.35 → OPEN
  static const double curlRatioGrabThreshold = 1.15;    // 1.15-1.35 → GRAB
  static const double curlRatioFistThreshold = 1.15;    // Curl ratio < 1.15 → FIST

  // Mediapipe landmark indices
  static const int wrist = 0;
  static const int thumbTip = 4;
  static const int indexTip = 8;
  static const int middleTip = 12;
  static const int ringTip = 16;
  static const int pinkyTip = 20;

  static const int thumbPip = 3;
  static const int indexPip = 6;
  static const int middlePip = 10;
  static const int ringPip = 14;
  static const int pinkyPip = 18;

  static const int thumbMcp = 2;
  static const int indexMcp = 5;
  static const int middleMcp = 9;
  static const int ringMcp = 13;
  static const int pinkyMcp = 17;

  // State tracking
  int _frameId = 0;
  double _lastCurlRatio = 0.0;
  HandGestureType _lastGesture = HandGestureType.unknown;
  int _gestureStickinessFrames = 0;
  static const int gestureStickinessThreshold = 3; // Stabilize gestures over 3 frames

  /// Detect hand gesture from 21 landmarks
  HandGestureDetection detect(List<Landmark3D> landmarks) {
    assert(landmarks.length == 21, 'Expected 21 landmarks, got ${landmarks.length}');

    _frameId++;

    // Calculate curl ratio (normalized compression metric)
    final curlRatio = _calculateCurlRatio(landmarks);
    _lastCurlRatio = curlRatio;

    // Determine gesture from curl ratio with hysteresis
    final rawGesture = _classifyFromCurlRatio(curlRatio);
    final gesture = _applyGestureHysteresis(rawGesture);

    // Calculate confidence (based on landmark distribution and consistency)
    final confidence = _calculateConfidence(landmarks, gesture);

    debugPrint(
      '[HandGestureEngine] Frame $_frameId: gesture=$gesture, curlRatio=${curlRatio.toStringAsFixed(2)}, confidence=${confidence.toStringAsFixed(2)}',
    );

    return HandGestureDetection(
      gesture: gesture,
      confidence: confidence,
      curlRatio: curlRatio,
      landmarks: landmarks,
      frameId: _frameId,
    );
  }

  /// Calculate curl ratio from all five fingers
  /// Higher curl ratio = more open hand
  double _calculateCurlRatio(List<Landmark3D> landmarks) {
    final tipPipDistances = <double>[
      landmarks[thumbTip].distance2DTo(landmarks[thumbPip]),
      landmarks[indexTip].distance2DTo(landmarks[indexPip]),
      landmarks[middleTip].distance2DTo(landmarks[middlePip]),
      landmarks[ringTip].distance2DTo(landmarks[ringPip]),
      landmarks[pinkyTip].distance2DTo(landmarks[pinkyPip]),
    ];

    // Baseline: distance from wrist to PIP (expected open hand distance)
    final wristPipDistances = <double>[
      landmarks[thumbPip].distance2DTo(landmarks[wrist]),
      landmarks[indexPip].distance2DTo(landmarks[wrist]),
      landmarks[middlePip].distance2DTo(landmarks[wrist]),
      landmarks[ringPip].distance2DTo(landmarks[wrist]),
      landmarks[pinkyPip].distance2DTo(landmarks[wrist]),
    ];

    // Curl ratio = average(tipPipDistances) / average(wristPipDistances)
    // If curl ratio is high, fingers are extended (open). Low ratio = fingers curled (fist).
    final avgTipPip = tipPipDistances.reduce((a, b) => a + b) / tipPipDistances.length;
    final avgWristPip = wristPipDistances.reduce((a, b) => a + b) / wristPipDistances.length;

    return avgWristPip > 0 ? avgTipPip / avgWristPip : 0.0;
  }

  /// Classify gesture from raw curl ratio
  HandGestureType _classifyFromCurlRatio(double curlRatio) {
    if (curlRatio > curlRatioOpenThreshold) {
      return HandGestureType.open;
    } else if (curlRatio > curlRatioGrabThreshold) {
      return HandGestureType.grab;
    } else {
      return HandGestureType.fist;
    }
  }

  /// Apply hysteresis to smooth out flickering between gesture states
  /// Requires 3 consecutive frames of same gesture before switching
  HandGestureType _applyGestureHysteresis(HandGestureType rawGesture) {
    if (rawGesture == _lastGesture) {
      _gestureStickinessFrames++;
    } else {
      _gestureStickinessFrames = 1;
    }

    if (_gestureStickinessFrames >= gestureStickinessThreshold) {
      _lastGesture = rawGesture;
    }

    return _lastGesture;
  }

  /// Calculate confidence based on landmark distribution
  /// Higher confidence when landmarks are well-distributed and not clustered
  double _calculateConfidence(List<Landmark3D> landmarks, HandGestureType gesture) {
    // Ensure all landmarks are within valid normalized range [0, 1]
    bool allInRange = landmarks.every((l) => l.x >= 0 && l.x <= 1 && l.y >= 0 && l.y <= 1);
    if (!allInRange) return 0.3; // Poor confidence for out-of-range landmarks

    // Check spread of landmarks (should not be too clustered)
    final centroidX = landmarks.map((l) => l.x).reduce((a, b) => a + b) / landmarks.length;
    final centroidY = landmarks.map((l) => l.y).reduce((a, b) => a + b) / landmarks.length;

    final spread = landmarks.map((l) {
      final dx = l.x - centroidX;
      final dy = l.y - centroidY;
      return math.sqrt(dx * dx + dy * dy);
    }).reduce((a, b) => a + b) / landmarks.length;

    // Good spread: 0.15-0.35. Too small or too large = poor confidence
    final spreadConfidence = (spread >= 0.15 && spread <= 0.35) ? 1.0 : 0.6;

    // Base confidence adjusted by gesture stability (hysteresis frames)
    final stabilityBonus = (_gestureStickinessFrames / gestureStickinessThreshold).clamp(0.5, 1.0);

    return (spreadConfidence * stabilityBonus).clamp(0.0, 1.0);
  }

  /// Reset internal state (call when switching users or resetting detection)
  void reset() {
    _frameId = 0;
    _lastCurlRatio = 0.0;
    _lastGesture = HandGestureType.unknown;
    _gestureStickinessFrames = 0;
  }

  /// Diagnostic: Get current engine state
  Map<String, dynamic> getDiagnostics() => {
    'frameId': _frameId,
    'lastCurlRatio': _lastCurlRatio,
    'lastGesture': _lastGesture.name,
    'gestureStickinessFrames': _gestureStickinessFrames,
  };
}
