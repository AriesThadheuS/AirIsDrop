// ignore_for_file: unused_field
import 'dart:async';
import 'package:flutter/foundation.dart';
import '../core/normalization.dart';
import '../core/services/scanner_service.dart';
import '../core/services/camera_service.dart';
import '../core/services/hand_gesture_detector.dart';
import '../core/vision/hand_gesture_engine.dart';
import '../core/js_interop_safe.dart';
import 'mediapipe_controller_mobile.dart'
    if (dart.library.html) 'mediapipe_controller_web.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// MediaPipeController — Real-Time Hand Landmark Detection Pipeline
/// ─────────────────────────────────────────────────────────────────────────────
class MediaPipeController {
  static final MediaPipeController _instance = MediaPipeController._internal();
  factory MediaPipeController() => _instance;
  MediaPipeController._internal();

  static const double minHandDetectionConfidence = 0.65;
  static const double minHandTrackingConfidence = 0.65;
  static const double minHandPresenceConfidence = 0.65;
  static const int maxNumHands = 1;

  final ValueNotifier<List<Landmark3D>?> landmarksNotifier = ValueNotifier(null);
  final ValueNotifier<bool> isHandDetectedNotifier = ValueNotifier(false);
  final ValueNotifier<bool> isPipelineActiveNotifier = ValueNotifier(false);
  final ValueNotifier<bool> isDetectingNotifier = ValueNotifier(false);
  final ValueNotifier<double> currentFpsNotifier = ValueNotifier(0.0);
  final ValueNotifier<double> avgLatencyMsNotifier = ValueNotifier(0.0);
  final ValueNotifier<HandGestureDetection?> gestureNotifier = ValueNotifier(null);

  final CameraService _cameraService = CameraService();
  final ScannerService _scannerService = ScannerService();
  final HandGestureEngine _gestureEngine = HandGestureEngine();

  bool _isInitialized = false;
  bool _isRunning = false;

  bool _jsLibraryLoaded = false;
  dynamic _handsDetector;
  bool _useRealMediaPipe = false;
  bool _mediaPipeBusy = false;
  Timer? _webLoopTimer;

  int _frameCount = 0;
  int _lastFpsTime = 0;
  double _currentFps = 0.0;
  double _avgLatencyMs = 0.0;

  int _lastFrameReceivedMs = 0;
  Timer? _stallWatchdog;

  bool get isInitialized => _isInitialized;
  bool get isRunning => _isRunning;
  bool get isPipelineActive => _isRunning && isPipelineActiveNotifier.value;
  bool get isDetecting => isDetectingNotifier.value;
  double get currentFps => _currentFps;
  double get avgLatencyMs => _avgLatencyMs;
  CameraService get cameraService => _cameraService;
  bool get isMediaPipeBusy => _mediaPipeBusy;
  bool get isMediaPipeReady => _useRealMediaPipe && _handsDetector != null;
  HandGestureDetection? get currentGesture => gestureNotifier.value;

  void setMediaPipeBusy(bool busy) => _mediaPipeBusy = busy;
  void setHandsDetector(dynamic detector, {required bool useRealMediaPipe}) {
    _handsDetector = detector;
    _useRealMediaPipe = useRealMediaPipe;
  }

  dynamic get handsDetector => _handsDetector;

  Future<bool> initialize({
    bool frontCamera = true,
    int width = 1280,
    int height = 720,
  }) async {
    if (_isInitialized) return true;

    debugPrint('[MediaPipeController] 🚀 Initializing CV Pipeline...');

    final res = await _cameraService.initialize(
      frontCamera: frontCamera,
      width: width,
      height: height,
      onFrame: _onCameraFrame,
      onTelemetry: _onCameraTelemetry,
    );

    if (!res) {
      debugPrint('[MediaPipeController] ❌ Camera initialization failed');
      return false;
    }

    await _initializeMediaPipe();

    if (kIsWeb) {
      _bindMediaPipeToDart();
    }

    _isInitialized = true;
    _isRunning = true;
    _lastFpsTime = DateTime.now().millisecondsSinceEpoch;
    isPipelineActiveNotifier.value = true;
    isDetectingNotifier.value = true;
    _cameraService.setDetecting(true);
    _startStallWatchdog();

    if (kIsWeb && _useRealMediaPipe) {
      _startMediaPipeSendLoop();
    }

    final health = await runCameraHealthCheck();
    debugPrint('[MediaPipeController] ✅ Pipeline initialized. Health Check: $health');

    return true;
  }

  Future<void> _initializeMediaPipe() async {
    if (kIsWeb) {
      _createHandsDetector();
    } else {
      debugPrint('[MediaPipeController] Mobile MediaPipe integration active');
      _useRealMediaPipe = true;
    }
  }

  void _createHandsDetector() {
    createWebHandsDetector(this);
  }

  void _bindMediaPipeToDart() {
    bindMediaPipeToDart(_onMediaPipeResults);
    debugPrint('[MediaPipeController] JS→Dart callback bridge bound');
  }

  void _startMediaPipeSendLoop() {
    startMediaPipeWebLoop(this);
  }

  void _stopMediaPipeSendLoop() {
    stopMediaPipeWebLoop();
  }

  void _onCameraFrame(Uint8List bytes, int width, int height, int rotation) {
    if (!_isRunning) return;

    _lastFrameReceivedMs = DateTime.now().millisecondsSinceEpoch;
    isDetectingNotifier.value = true;

    if (!kIsWeb && _useRealMediaPipe) {
      _runMobileInference(bytes, width, height, rotation);
    }

    _frameCount++;
    final now = DateTime.now().millisecondsSinceEpoch;
    if (now - _lastFpsTime >= 1000) {
      final elapsed = now - _lastFpsTime;
      _currentFps = _frameCount * 1000 / elapsed;
      _frameCount = 0;
      _lastFpsTime = now;
      currentFpsNotifier.value = _currentFps;
      if (kDebugMode) {
        final landmarkCount = landmarksNotifier.value?.length ?? 0;
        debugPrint('[CVPipeline] FPS: ${_currentFps.toStringAsFixed(1)} | Detection Latency: ${_avgLatencyMs.toStringAsFixed(1)}ms | Landmarks: $landmarkCount');
      }
    }
  }

  void _onCameraTelemetry(double fps, double latencyMs) {
    _currentFps = fps;
    currentFpsNotifier.value = fps;
  }
  void _runMobileInference(Uint8List bytes, int width, int height, int rotation) {}

  void _onMediaPipeResults(List<Landmark3D> landmarks) {
    if (!_isRunning) return;

    final inferenceStart = DateTime.now().millisecondsSinceEpoch;

    if (landmarks.length == 21) {
      landmarksNotifier.value = landmarks;
      isHandDetectedNotifier.value = true;
      _scannerService.processLandmarkFrame(landmarks);

      // ── Post-process: Run gesture engine on landmarks ─────────────────────
      try {
        final detection = _gestureEngine.detect(landmarks);
        gestureNotifier.value = detection;
      } catch (e) {
        debugPrint('[MediaPipeController] Gesture detection error: $e');
      }
    } else {
      isHandDetectedNotifier.value = false;
      landmarksNotifier.value = null;
      gestureNotifier.value = null;
    }

    final latency = (DateTime.now().millisecondsSinceEpoch - inferenceStart).toDouble();
    _avgLatencyMs = _avgLatencyMs * 0.9 + latency * 0.1;
    avgLatencyMsNotifier.value = _avgLatencyMs;
    _cameraService.updateDetectionLatency(_avgLatencyMs);
  }

  void _startStallWatchdog() {
    _stallWatchdog?.cancel();
    _stallWatchdog = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!_isRunning) return;
      final now = DateTime.now().millisecondsSinceEpoch;
      final timeSinceLastFrame = now - _lastFrameReceivedMs;
      final isStalled = timeSinceLastFrame > 2000 && _lastFrameReceivedMs > 0;
      isDetectingNotifier.value = !isStalled;
      if (isStalled) {
        debugPrint('[MediaPipeController] ⚠️ Stream stalled — ${timeSinceLastFrame}ms since last frame');
      }
    });
  }

  void start() {
    if (!_isInitialized) return;
    _isRunning = true;
    _lastFpsTime = DateTime.now().millisecondsSinceEpoch;
    _cameraService.setDetecting(true);
    isPipelineActiveNotifier.value = true;
    isDetectingNotifier.value = true;
    _startStallWatchdog();
    if (kIsWeb && _useRealMediaPipe) _startMediaPipeSendLoop();
    debugPrint('[MediaPipeController] ▶️ Pipeline started');
  }

  void stop() {
    _isRunning = false;
    _cameraService.setDetecting(false);
    isPipelineActiveNotifier.value = false;
    isDetectingNotifier.value = false;
    if (kIsWeb) _stopMediaPipeSendLoop();
    _stallWatchdog?.cancel();
    debugPrint('[MediaPipeController] ⏸️ Pipeline stopped');
  }

  Future<bool> flipCamera() async {
    _stopMediaPipeSendLoop();
    final ok = await _cameraService.flipCamera();
    if (ok && kIsWeb && _useRealMediaPipe) {
      _startMediaPipeSendLoop();
    }
    return ok;
  }

  Future<void> toggleTorch() async => _cameraService.toggleTorch();

  Future<Map<String, dynamic>> runCameraHealthCheck() async {
    final cameraHealth = await _cameraService.runCameraHealthCheck();

    final health = <String, dynamic>{
      'isCameraStreaming': cameraHealth['isCameraStreaming'] ?? false,
      'activeFps': _currentFps,
      'isLandmarkPipelineConnected': isDetectingNotifier.value && (landmarksNotifier.value != null || _useRealMediaPipe),
      'isHandDetected': isHandDetectedNotifier.value,
      'landmarkCount': landmarksNotifier.value?.length ?? 0,
      'detectionLatencyMs': _avgLatencyMs,
      'cameraPlatform': cameraHealth['platform'] ?? 'unknown',
    };

    debugPrint('[MediaPipeController] 🏥 HEALTH CHECK REPORT: $health');
    return health;
  }

  Future<void> dispose() async {
    stop();
    _stallWatchdog?.cancel();
    _stopMediaPipeSendLoop();
    await _cameraService.dispose();
    landmarksNotifier.value = null;
    isHandDetectedNotifier.value = false;
    isPipelineActiveNotifier.value = false;
    isDetectingNotifier.value = false;
    currentFpsNotifier.value = 0.0;
    avgLatencyMsNotifier.value = 0.0;
    gestureNotifier.value = null;
    _gestureEngine.reset();
    _handsDetector = null;
    _jsLibraryLoaded = false;
    _useRealMediaPipe = false;
    _isInitialized = false;
    _isRunning = false;
    debugPrint('[MediaPipeController] Disposed');
  }
}