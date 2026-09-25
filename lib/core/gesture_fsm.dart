import 'package:flutter/foundation.dart';
import 'normalization.dart';

/// Directional gesture mode for Sender vs Receiver
enum GestureMode {
  sender,   // Sender: WAITING → OPEN_PALM → PARTIAL_CLOSE_GRAB
  receiver, // Receiver: WAITING → FIST_CLOSED → OPEN_PALM_RELEASE
}

/// Gesture states for Ephemeral Spatial Hand-Grab & Release Protocol
enum GestureState {
  waiting,           // Initial state - waiting for hand gesture
  openPalmDetected,  // Sender: open palm detected (> 1.35), waiting for partial close
  partialCloseGrab,  // Sender: partial close grab locked (1.15 <= ratio <= 1.30) -> DATA GRABBED
  fistDetected,      // Receiver: fist closed detected (< 1.15), waiting for release
  openPalmRelease,   // Receiver: open palm release locked (> 1.35) -> DATA RELEASED / READY FOR PIN
  
  // Backward-compatibility aliases
  fistLocked,
  openPalmLocked,
}

/// ─────────────────────────────────────────────────────────────────────────────
/// GestureFSM — Spatial Hand-Grab & Release Gesture FSM
/// ─────────────────────────────────────────────────────────────────────────────

class GestureFSM {
  final GestureMode _mode;
  GestureState _state = GestureState.waiting;
  int _consecutiveGrabFrames = 0;
  int _consecutiveReleaseFrames = 0;

  static const double tOpenRatio = 1.35;
  static const double tGrabMinRatio = 1.15;
  static const double tGrabMaxRatio = 1.30;
  static const double tFistMaxRatio = 1.15;
  static const double tFistRatio = 1.15; // Test compatibility alias

  static const int minGrabFrames = 2;
  static const int minReleaseFrames = 2;

  GestureState get state => _state;
  double lastInnerPalmRatio = 0.0;

  bool get isGrabbed => _mode == GestureMode.sender && (_state == GestureState.partialCloseGrab || _state == GestureState.fistLocked);
  bool get isReleased => _mode == GestureMode.receiver && (_state == GestureState.openPalmRelease || _state == GestureState.openPalmLocked);

  bool get isLocked => isGrabbed || isReleased;

  bool get isOpenPalmDetected => _mode == GestureMode.sender && _state == GestureState.openPalmDetected;
  bool get isFistDetected => _mode == GestureMode.receiver && _state == GestureState.fistDetected;

  bool get isPartialCloseGrab => isGrabbed;
  bool get isOpenPalmRelease => isReleased;

  // Backward compatibility aliases
  bool get isFistLocked => isGrabbed;
  bool get isOpenPalmLocked => isReleased;

  static bool isOpenPalm(double ratio) => ratio > tOpenRatio;
  static bool isFist(dynamic landmarksOrRatio, [double? ratio]) {
    final double r = ratio ?? (landmarksOrRatio is double ? landmarksOrRatio : 0.0);
    return r < tFistMaxRatio;
  }

  GestureFSM({required GestureMode mode}) : _mode = mode;

  /// Computes the Curl Ratio R_curl based on fingertips 8, 12, 16, 20 and D_base (0 -> 9).
  static double calculateCurlRatio(List<Landmark3D> rawLandmarks) {
    if (rawLandmarks.length != 21) return 0.0;

    final wrist = rawLandmarks[0];
    final middleMcp = rawLandmarks[9];

    final double dBase = (wrist - middleMcp).norm;
    if (dBase < 1e-6) return 0.0;

    final fingertips = [8, 12, 16, 20];
    double sumRatios = 0.0;
    for (final tipIdx in fingertips) {
      final tip = rawLandmarks[tipIdx];
      sumRatios += (wrist - tip).norm / dBase;
    }

    return sumRatios / 4.0;
  }

  /// Computes the INNER PALM RATIO from 21 MediaPipe landmarks.
  static double calculateInnerPalmRatio(List<Landmark3D> rawLandmarks) {
    return calculateCurlRatio(rawLandmarks);
  }

  static bool checkFingerFold(List<Landmark3D> rawLandmarks) {
    if (rawLandmarks.length != 21) return false;
    final palmCenter = Landmark3D(
      (rawLandmarks[1].x + rawLandmarks[5].x + rawLandmarks[9].x + rawLandmarks[13].x + rawLandmarks[17].x) / 5.0,
      (rawLandmarks[1].y + rawLandmarks[5].y + rawLandmarks[9].y + rawLandmarks[13].y + rawLandmarks[17].y) / 5.0,
      (rawLandmarks[1].z + rawLandmarks[5].z + rawLandmarks[9].z + rawLandmarks[13].z + rawLandmarks[17].z) / 5.0,
    );

    final mcpNodes = [rawLandmarks[1], rawLandmarks[5], rawLandmarks[9], rawLandmarks[13], rawLandmarks[17]];
    int foldedCount = 0;
    for (final mcp in mcpNodes) {
      final mcpToWrist = (mcp - rawLandmarks[0]).norm;
      final mcpToCenter = (mcp - palmCenter).norm;
      if (mcpToWrist < mcpToCenter * 0.85) foldedCount++;
    }
    return foldedCount >= 3;
  }

  /// Process incoming landmark frame
  bool processFrame(List<Landmark3D> rawLandmarks) {
    lastInnerPalmRatio = calculateInnerPalmRatio(rawLandmarks);

    final bool isOpenPalmFrame = lastInnerPalmRatio > tOpenRatio;
    final bool isPartialGrabFrame = lastInnerPalmRatio >= tGrabMinRatio && lastInnerPalmRatio <= tGrabMaxRatio;
    final bool isFistClosedFrame = lastInnerPalmRatio < tFistMaxRatio || checkFingerFold(rawLandmarks);

    switch (_mode) {
      case GestureMode.sender:
        return _processSenderFrame(isOpenPalmFrame, isPartialGrabFrame, isFistClosedFrame);
      case GestureMode.receiver:
        return _processReceiverFrame(isOpenPalmFrame, isFistClosedFrame);
    }
  }

  /// Sender: OPEN_PALM (>1.35) -> PARTIAL_CLOSE_GRAB (1.15..1.30) -> DATA GRABBED
  bool _processSenderFrame(bool isOpenPalmFrame, bool isPartialGrabFrame, bool isFistClosedFrame) {
    switch (_state) {
      case GestureState.waiting:
        if (isOpenPalmFrame) {
          _state = GestureState.openPalmDetected;
          _consecutiveGrabFrames = 0;
          debugPrint('[GestureFSM SENDER] → OPEN_PALM_DETECTED');
        } else if (isFistClosedFrame) {
          reset();
        }
        return false;

      case GestureState.openPalmDetected:
        if (isPartialGrabFrame || isFistClosedFrame) {
          _consecutiveGrabFrames++;
          if (_consecutiveGrabFrames >= minGrabFrames) {
            _state = GestureState.partialCloseGrab;
            debugPrint('[GestureFSM SENDER] → PARTIAL_CLOSE_GRAB (DATA GRABBED)');
            return true;
          }
        } else if (isOpenPalmFrame) {
          _consecutiveGrabFrames = 0;
        }
        return false;

      case GestureState.partialCloseGrab:
      case GestureState.fistLocked:
        return false;

      case GestureState.fistDetected:
      case GestureState.openPalmRelease:
      case GestureState.openPalmLocked:
        reset();
        return false;
    }
  }

  /// Receiver: FIST_CLOSED (<1.15) -> OPEN_PALM_RELEASE (>1.35) -> DATA RELEASED / READY FOR PIN
  bool _processReceiverFrame(bool isOpenPalmFrame, bool isFistClosedFrame) {
    switch (_state) {
      case GestureState.waiting:
        if (isFistClosedFrame) {
          _state = GestureState.fistDetected;
          _consecutiveReleaseFrames = 0;
          debugPrint('[GestureFSM RECEIVER] → FIST_DETECTED');
        } else if (isOpenPalmFrame) {
          reset();
        }
        return false;

      case GestureState.fistDetected:
        if (isOpenPalmFrame) {
          _consecutiveReleaseFrames++;
          if (_consecutiveReleaseFrames >= minReleaseFrames) {
            _state = GestureState.openPalmRelease;
            debugPrint('[GestureFSM RECEIVER] → OPEN_PALM_RELEASE (DATA RELEASED / READY FOR PIN)');
            return true;
          }
        } else if (isFistClosedFrame) {
          _consecutiveReleaseFrames = 0;
        }
        return false;

      case GestureState.openPalmRelease:
      case GestureState.openPalmLocked:
        return false;

      case GestureState.openPalmDetected:
      case GestureState.partialCloseGrab:
      case GestureState.fistLocked:
        reset();
        return false;
    }
  }

  void reset() {
    _state = GestureState.waiting;
    _consecutiveGrabFrames = 0;
    _consecutiveReleaseFrames = 0;
    lastInnerPalmRatio = 0.0;
  }
}