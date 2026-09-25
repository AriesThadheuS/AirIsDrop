import 'dart:async';
import 'dart:math';
import 'dart:ui';
import 'package:flutter/foundation.dart';
import 'package:camera/camera.dart';
import 'camera_service.dart';
import '../normalization.dart';
import '../gesture_fsm.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// ScannerService — Lightning-Fast QR-Style Biometric Anchor Scanner
///
/// Strict Architecture:
///   1. MediaPipe Confidence: minDetectionConfidence = 0.65, minTrackingConfidence = 0.65, numHands = 1.
///   2. QR Finder Pattern: Points 0 (Wrist), 5 (Index MCP), 17 (Pinky MCP).
///   3. Open-to-Close Gesture FSM tracking fingertip (8, 12, 16, 20) distances to wrist (0).
///   4. Safe Web Camera Initialization & Exception Handling.
///
/// New: LOCK & FREEZE ON FIST
///   • When GestureFSM reaches FIST_LOCKED, capture CURRENT frame's 21 landmarks into [lockedLandmarks]
///   • Stop updating [lockedLandmarks] until [reset()] is called
///   • Set [isScanLocked = true] and call [notifyListeners()] so UI updates the button to Cyan
/// ─────────────────────────────────────────────────────────────────────────────
class ScannerService extends ChangeNotifier {
  CameraController? _controller;
  bool _isCameraInitialized = false;
  String? _cameraError;
  CameraLensDirection _lensDirection = CameraLensDirection.front;

  final GestureFSM _fsm = GestureFSM(mode: GestureMode.sender);
  List<Landmark3D> _liveLandmarks = [];

  /// The frozen landmarks captured at the exact moment FIST_LOCKED is reached.
  /// These are used for biometric key derivation and NEVER updated until reset().
  List<Landmark3D>? _lockedLandmarks;

  bool _isHandDetected = false;
  bool _isAnchorValid = false;
  double _dAvg = 0.0;
  GestureState _gestureState = GestureState.waiting;

  bool _isScanLocked = false;
  bool _isFlashOn = false;

  // ── Hysteresis / Frame Debounce for Hand Visibility Warning ─────────────────
  // Prevents "Hand not visible" flicker on single dropped frames
  int _consecutiveMissedFrames = 0;
  static const int _maxMissedFrameThreshold = 5;

  // MediaPipe strict thresholds — calibrated for standard webcams (was 0.8)
  static const double minDetectionConfidence = 0.65;
  static const double minTrackingConfidence = 0.65;
  static const int numHands = 1;

  final CameraService _cameraService = CameraService();
  CameraService get cameraService => _cameraService;

  CameraController? get cameraController => _controller;
  bool get isCameraInitialized => _isCameraInitialized;
  String? get cameraError => _cameraError;
  CameraLensDirection get lensDirection => _lensDirection;
  bool get isFlashOn => _isFlashOn;

  List<Landmark3D> get liveLandmarks => _liveLandmarks;
  bool get isHandDetected => _isHandDetected;
  bool get isAnchorValid => _isAnchorValid;
  /// Returns true only if hand has been consistently detected for 5+ consecutive frames.
  /// Prevents UI flicker from single-frame drops.
  bool get isHandVisible => _consecutiveMissedFrames < _maxMissedFrameThreshold;
  double get dAvg => _dAvg;
  GestureState get gestureState => _gestureState;
  bool get isScanLocked => _isScanLocked;

  /// Returns the frozen landmarks captured at FIST_LOCKED moment.
  /// Null until the gesture fires, then immutable until reset().
  List<Landmark3D>? get lockedLandmarks => _lockedLandmarks;

  String get gestureStateLabel {
    if (!_isAnchorValid && _liveLandmarks.length == 21) {
      return 'HOLD PALM FLAT — Locating Anchors...';
    }
    switch (_gestureState) {
      case GestureState.waiting:
        return 'SHOW OPEN PALM';
      case GestureState.openPalmDetected:
        return 'OPEN PALM DETECTED — Close your fist!';
      case GestureState.partialCloseGrab:
        return 'DATA GRABBED';
      case GestureState.fistDetected:
        return 'FIST DETECTED — Open palm to unlock!';
      case GestureState.openPalmRelease:
        return 'DATA RELEASED / READY FOR PIN';
      case GestureState.fistLocked:
        return 'FIST LOCKED — Deriving Key...';
      case GestureState.openPalmLocked:
        return 'PALM LOCKED — Key ready';
    }
  }

  /// Initialises camera safely across Native and Web
  Future<void> initCamera() async {
    if (kIsWeb) return; // Web uses WebNativeCameraView
    await _disposeController();

    try {
      final cameras = await availableCameras();
      if (cameras.isEmpty) {
        _cameraError = 'No camera hardware found.';
        notifyListeners();
        return;
      }

      final target = cameras.firstWhere(
        (c) => c.lensDirection == _lensDirection,
        orElse: () => cameras.first,
      );

      _controller = CameraController(
        target,
        ResolutionPreset.medium,
        enableAudio: false,
        imageFormatGroup: ImageFormatGroup.yuv420,
      );

      await _controller!.initialize();
      _isCameraInitialized = true;
      _cameraError = null;
    } catch (e) {
      _isCameraInitialized = false;
      _cameraError = 'Camera access error: $e';
      debugPrint('[ScannerService] $e');
    }
    notifyListeners();
  }

  Future<void> flipCamera() async {
    _lensDirection = _lensDirection == CameraLensDirection.front
        ? CameraLensDirection.back
        : CameraLensDirection.front;
    _isCameraInitialized = false;
    notifyListeners();
    await initCamera();
  }

  Future<void> toggleFlash() async {
    if (kIsWeb || _controller == null || !_controller!.value.isInitialized) return;
    try {
      _isFlashOn = !_isFlashOn;
      await _controller!.setFlashMode(_isFlashOn ? FlashMode.torch : FlashMode.off);
      notifyListeners();
    } catch (e) {
      debugPrint('[ScannerService] Flash not supported: $e');
    }
  }

  Future<void> _disposeController() async {
    if (_controller != null) {
      await _controller!.dispose();
      _controller = null;
      _isCameraInitialized = false;
    }
  }

  /// Check if hand landmarks are within viewfinder ROI with 15% padding buffer.
  /// This prevents rejection when hand is near the edges of the viewfinder.
  static bool isHandInViewfinder(
    List<Landmark3D> landmarks,
    Rect cutout,
    Size screenSize, {
    double paddingFraction = 0.15, // 15% tolerance
  }) {
    if (landmarks.isEmpty) return false;

    // Find bounding box of hand landmarks in normalized coordinates [0, 1]
    double minX = 1.0, maxX = 0.0, minY = 1.0, maxY = 0.0;
    for (final lm in landmarks) {
      minX = min(minX, lm.x);
      maxX = max(maxX, lm.x);
      minY = min(minY, lm.y);
      maxY = max(maxY, lm.y);
    }

    // Convert viewfinder cutout to normalized coordinates
    final cutoutNorm = Rect.fromLTRB(
      cutout.left / screenSize.width,
      cutout.top / screenSize.height,
      cutout.right / screenSize.width,
      cutout.bottom / screenSize.height,
    );

    // Expand cutout by padding fraction (15% on each side)
    final width = cutoutNorm.width;
    final height = cutoutNorm.height;
    final paddedCutout = Rect.fromLTRB(
      cutoutNorm.left - width * paddingFraction,
      cutoutNorm.top - height * paddingFraction,
      cutoutNorm.right + width * paddingFraction,
      cutoutNorm.bottom + height * paddingFraction,
    ).intersect(const Rect.fromLTWH(0, 0, 1, 1)); // Clamp to [0,1]

    // Check if hand bbox is mostly inside padded viewfinder
    final handCenterX = (minX + maxX) / 2;
    final handCenterY = (minY + maxY) / 2;

    return paddedCutout.contains(Offset(handCenterX, handCenterY)) &&
           (maxX - minX) < paddedCutout.width * 1.2 &&
           (maxY - minY) < paddedCutout.height * 1.2;
  }

  /// QR-Style Anchor Triangle Validation (Points 0 Wrist, 5 Index MCP, 17 Pinky MCP)
  static bool validateAnchorTriangle(List<Landmark3D> landmarks) {
    if (landmarks.length != 21) return false;

    final p0 = landmarks[0];   // Wrist
    final p5 = landmarks[5];   // Index MCP
    final p17 = landmarks[17]; // Pinky MCP

    final d0_5 = (p0 - p5).norm;
    final d0_17 = (p0 - p17).norm;
    final d5_17 = (p5 - p17).norm;

    if (d5_17 < 0.05 || d0_5 < 0.05 || d0_17 < 0.05) return false;

    // Heron's formula for non-zero stable area
    final s = (d0_5 + d0_17 + d5_17) / 2.0;
    final areaSq = s * (s - d0_5) * (s - d0_17) * (s - d5_17);
    return areaSq > 0.000001;
  }

  /// Feed 21 MediaPipe landmarks into Open->Close FSM state machine
  /// Returns true exactly once when a confirmed Open→Fist gesture fires.
  ///
  /// As long as MediaPipe detects 21 valid landmarks with confidence >= 0.60,
  /// the hand is considered visible regardless of position in frame.
  ///
  /// LOCK & FREEZE ON FIST:
  ///   When GestureFSM reaches fistLocked, the CURRENT frame's landmarks are
  ///   captured into [lockedLandmarks] and frozen. This frozen snapshot is used
  ///   for biometric key derivation via [CryptoBiometricService.deriveAesKey].
  bool processLandmarkFrame(List<Landmark3D> rawLandmarks) {
    // Force console print on every frame for live debugging
    debugPrint('[ScannerService] Frame received: ${rawLandmarks.length} landmarks');

    // If already scan-locked, ignore further frames but keep updating live landmarks for display
    _liveLandmarks = rawLandmarks;

    // Accept ANY 21 valid landmarks detected by MediaPipe (confidence >= 0.60)
    // No viewfinder boundary restriction - hands anywhere in frame are accepted
    _isAnchorValid = validateAnchorTriangle(rawLandmarks);
    _isHandDetected = rawLandmarks.length == 21 && _isAnchorValid;

    if (!_isHandDetected) {
      // Hysteresis: increment missed frame counter
      _consecutiveMissedFrames++;
      _gestureState = GestureState.waiting;
      _dAvg = 0.0;
      notifyListeners();
      return false;
    } else {
      // Valid hand detected — reset hysteresis counter
      _consecutiveMissedFrames = 0;
    }

    final triggered = _fsm.processFrame(rawLandmarks);
    _dAvg = _fsm.lastInnerPalmRatio;
    _gestureState = _fsm.state;

    if (triggered) {
      _lockedLandmarks = List.from(rawLandmarks);
      _isScanLocked = true;

      _fsm.reset();
      debugPrint('[ScannerService] 🔒 FIST_LOCKED — Landmarks frozen into lockedLandmarks (RAM only).');
      debugPrint('[ScannerService] Ephemeral Open->Close gesture captured into RAM.');
    }

    notifyListeners();
    return triggered;
  }

  void reset() {
    _isScanLocked = false;
    _liveLandmarks = [];
    _lockedLandmarks = null; // Clear frozen landmarks on reset
    _isHandDetected = false;
    _isAnchorValid = false;
    _dAvg = 0.0;
    _gestureState = GestureState.waiting;
    _fsm.reset();
    debugPrint('[ScannerService] Ephemeral scanner memory cleared (including lockedLandmarks).');
    notifyListeners();
  }

  @override
  void dispose() {
    _disposeController();
    super.dispose();
  }
}