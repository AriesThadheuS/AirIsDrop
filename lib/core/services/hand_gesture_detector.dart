// ─────────────────────────────────────────────────────────────────────────────
// Hand Gesture Detector Service
// Bridges Camera Frames → Gesture Engine → UI Notifiers
//
// Responsibilities:
// 1. Listen to camera frame updates
// 2. Convert frames to MediaPipe landmarks (via JS interop on web)
// 3. Feed landmarks to gesture engine
// 4. Notify UI components via ValueNotifier
// 5. Track telemetry (FPS, detection latency, gesture state)
// ─────────────────────────────────────────────────────────────────────────────

import 'dart:async';
import 'package:flutter/foundation.dart';

import '../normalization.dart';
import '../vision/hand_gesture_engine.dart';
import 'camera_service.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// HandGestureDetector — Central gesture detection coordinator
/// ─────────────────────────────────────────────────────────────────────────────
class HandGestureDetector {
  // Singleton
  static final HandGestureDetector _instance = HandGestureDetector._internal();
  factory HandGestureDetector() => _instance;
  HandGestureDetector._internal();

  // ── Dependencies ─────────────────────────────────────────────────────────────
  final CameraService _camera = CameraService();
  final HandGestureEngine _gestureEngine = HandGestureEngine();

  // ── State ────────────────────────────────────────────────────────────────────
  bool _isActive = false;
  bool _isProcessing = false;

  // ── Notifiers ────────────────────────────────────────────────────────────────
  /// Emits latest detected landmarks [List<Landmark3D>?]
  final ValueNotifier<List<Landmark3D>?> landmarksNotifier =
      ValueNotifier<List<Landmark3D>?>(null);

  /// Emits latest hand gesture detection result
  final ValueNotifier<HandGestureDetection?> gestureNotifier =
      ValueNotifier<HandGestureDetection?>(null);

  /// Emits camera streaming state
  final ValueNotifier<bool> isStreamingNotifier = ValueNotifier<bool>(false);

  /// Emits detection errors
  final ValueNotifier<String?> errorNotifier = ValueNotifier<String?>(null);

  /// Telemetry: Detection latency in milliseconds
  final ValueNotifier<double> latencyNotifier = ValueNotifier<double>(0.0);

  // ── Telemetry ────────────────────────────────────────────────────────────────
  int _landmarkFrameCount = 0;
  int _lastLandmarkTime = 0;
  double _averageLandmarkLatencyMs = 0.0;

  // ── JS Interop (Web-only) ────────────────────────────────────────────────────
  // On web, MediaPipe results come via JS callback (js_interop_bridge.dart)
  Function(List<dynamic> rawLandmarks)?
      _onMediaPipeResultsCallback; // Set by web implementations

  void setMediaPipeResultsCallback(
    Function(List<dynamic> rawLandmarks) callback,
  ) {
    _onMediaPipeResultsCallback = callback;
  }

  // ── Public API ───────────────────────────────────────────────────────────────

  /// Initialize gesture detector and start listening to camera frames
  Future<bool> initialize({
    required bool frontCamera,
    required int width,
    required int height,
  }) async {
    if (_isActive) {
      debugPrint('[HandGestureDetector] Already initialized');
      return true;
    }

    _isActive = true;
    errorNotifier.value = null;

    try {
      final ok = await _camera.initialize(
        frontCamera: frontCamera,
        width: width,
        height: height,
        onFrame: _onCameraFrame,
        onTelemetry: _onCameraTelemetry,
      );

      if (ok) {
        _camera.setDetecting(true);
        isStreamingNotifier.value = true;
        debugPrint('[HandGestureDetector] ✅ Initialized');
      } else {
        errorNotifier.value = _camera.cameraError ?? 'Failed to initialize camera';
        _isActive = false;
        isStreamingNotifier.value = false;
      }

      return ok;
    } catch (e) {
      errorNotifier.value = 'Initialization error: $e';
      _isActive = false;
      isStreamingNotifier.value = false;
      debugPrint('[HandGestureDetector] ❌ Error: $e');
      return false;
    }
  }

  /// On web: manually inject MediaPipe landmark results
  void injectMediaPipeLandmarks(List<dynamic> rawLandmarks) {
    if (!_isActive || _isProcessing) return;
    _isProcessing = true;

    try {
      final landmarks = _convertRawLandmarks(rawLandmarks);
      if (landmarks != null && landmarks.length == 21) {
        _processLandmarks(landmarks);
      }
    } catch (e) {
      debugPrint('[HandGestureDetector] MediaPipe injection error: $e');
    } finally {
      _isProcessing = false;
    }
  }

  /// Get current gesture state
  HandGestureDetection? get currentGesture => gestureNotifier.value;

  /// Get current landmarks
  List<Landmark3D>? get currentLandmarks => landmarksNotifier.value;

  /// Stop gesture detection
  Future<void> dispose() async {
    _isActive = false;
    _isProcessing = false;
    await _camera.dispose();
    _gestureEngine.reset();
    isStreamingNotifier.value = false;
    landmarksNotifier.value = null;
    gestureNotifier.value = null;
    debugPrint('[HandGestureDetector] Disposed');
  }

  /// Reset detector state
  void reset() {
    _gestureEngine.reset();
    landmarksNotifier.value = null;
    gestureNotifier.value = null;
    _landmarkFrameCount = 0;
    _averageLandmarkLatencyMs = 0.0;
  }

  /// Get diagnostics
  Map<String, dynamic> getDiagnostics() => {
    'isActive': _isActive,
    'isStreaming': isStreamingNotifier.value,
    'currentGesture': gestureNotifier.value?.gesture.name ?? 'none',
    'currentCurlRatio': gestureNotifier.value?.curlRatio ?? 0.0,
    'averageLandmarkLatencyMs': _averageLandmarkLatencyMs,
    'landmarkFrames': _landmarkFrameCount,
    'cameraFps': _camera.currentFps,
    'cameraError': _camera.cameraError,
    'engineState': _gestureEngine.getDiagnostics(),
  };

  // ── Callbacks (Private) ────────────────────────────────────────────────────

  /// Called when camera emits a frame (mobile/web)
  void _onCameraFrame(Uint8List bytes, int width, int height, int rotation) {
    if (!_isActive || !kIsWeb) return; // On web, we use JS interop instead

    // For mobile/future platforms: implement frame-to-landmark conversion here
    // For now, this is a placeholder for when native ML Kit / MediaPipe integration is added
  }

  /// Called when camera emits telemetry (FPS, latency)
  void _onCameraTelemetry(double fps, double latencyMs) {
    _camera.updateDetectionLatency(latencyMs);
  }

  /// Convert raw MediaPipe JSON array to Landmark3D list
  List<Landmark3D>? _convertRawLandmarks(List<dynamic> rawLandmarks) {
    try {
      if (rawLandmarks.length != 21) {
        debugPrint(
            '[HandGestureDetector] Invalid landmark count: ${rawLandmarks.length} (expected 21)');
        return null;
      }

      final landmarks = <Landmark3D>[];
      for (final raw in rawLandmarks) {
        if (raw is! Map<String, dynamic>) {
          return null;
        }
        final x = (raw['x'] as num?)?.toDouble() ?? 0.0;
        final y = (raw['y'] as num?)?.toDouble() ?? 0.0;
        final z = (raw['z'] as num?)?.toDouble() ?? 0.0;
        landmarks.add(Landmark3D(x, y, z));
      }
      return landmarks;
    } catch (e) {
      debugPrint('[HandGestureDetector] Landmark conversion error: $e');
      return null;
    }
  }

  /// Process landmarks through gesture engine and notify UI
  void _processLandmarks(List<Landmark3D> landmarks) {
    final detectStart = DateTime.now().millisecondsSinceEpoch;

    try {
      // Run gesture detection
      final detection = _gestureEngine.detect(landmarks);

      // Update telemetry
      _landmarkFrameCount++;
      final now = DateTime.now().millisecondsSinceEpoch;
      final latency = now - detectStart;
      _averageLandmarkLatencyMs =
          _averageLandmarkLatencyMs * 0.85 + latency * 0.15;

      // Notify UI
      landmarksNotifier.value = landmarks;
      gestureNotifier.value = detection;
      latencyNotifier.value = _averageLandmarkLatencyMs;
      errorNotifier.value = null;

      debugPrint(
        '[HandGestureDetector] Gesture: ${detection.gesture.name}, Latency: ${latency}ms',
      );
    } catch (e) {
      errorNotifier.value = 'Detection error: $e';
      debugPrint('[HandGestureDetector] Detection error: $e');
    }
  }
}
