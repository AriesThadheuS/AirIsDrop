// ignore: unused_import
import 'camera_service_mobile.dart'
    if (dart.library.html) 'camera_service_web.dart';

import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:plugin_platform_interface/plugin_platform_interface.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// CameraInitResult — Unified camera initialization result with permission state
/// ─────────────────────────────────────────────────────────────────────────────
enum CameraInitResultType { success, permissionDenied, permissionPending, unsupported, error }

class CameraInitResult {
  final CameraInitResultType type;
  final String? error;
  final bool isPermissionPending;

  CameraInitResult._({
    required this.type,
    this.error,
    this.isPermissionPending = false,
  });

  factory CameraInitResult.success() =>
      CameraInitResult._(type: CameraInitResultType.success);

  factory CameraInitResult.error(String error) =>
      CameraInitResult._(type: CameraInitResultType.error, error: error);

  factory CameraInitResult.permissionDenied(String error) =>
      CameraInitResult._(type: CameraInitResultType.permissionDenied, error: error);

  factory CameraInitResult.permissionPending() =>
      CameraInitResult._(type: CameraInitResultType.permissionPending, isPermissionPending: true);

  factory CameraInitResult.unsupported(String error) =>
      CameraInitResult._(type: CameraInitResultType.unsupported, error: error);

  bool get isSuccess => type == CameraInitResultType.success;
  bool get isPermissionDenied => type == CameraInitResultType.permissionDenied;
  bool get isError => type == CameraInitResultType.error;
  bool get isUnsupported => type == CameraInitResultType.unsupported;
}

/// ─────────────────────────────────────────────────────────────────────────────
/// CameraService — Cross-Platform Camera Stream Manager (Web & Mobile)
/// ─────────────────────────────────────────────────────────────────────────────

enum CameraPlatform { web, mobile, desktop }

class CameraService {
  // ── Singleton ────────────────────────────────────────────────────────────────
  static final CameraService _instance = CameraService._internal();
  factory CameraService() => _instance;
  CameraService._internal();

  // ── Configuration ────────────────────────────────────────────────────────────
  CameraPlatform _platform = CameraPlatform.mobile;
  bool _isFrontCamera = true;
  int _targetWidth = 1280;
  int _targetHeight = 720;

  // ── State ────────────────────────────────────────────────────────────────────
  bool _isStreaming = false;
  bool _isDetecting = false;
  bool _isPermissionPending = false;

  final ValueNotifier<bool> isDetectingNotifier = ValueNotifier(false);
  final ValueNotifier<bool> isPermissionPendingNotifier = ValueNotifier(false);

  // ── Frame metrics ────────────────────────────────────────────────────────────
  int _frameCount = 0;
  int _lastFpsTime = 0;
  double _currentFps = 0.0;
  double _avgDetectionLatencyMs = 0.0;

  // ── Callbacks ────────────────────────────────────────────────────────────────
  Function(Uint8List bytes, int width, int height, int rotation)? _onFrame;
  Function(double fps, double latencyMs)? _onTelemetry;

  // ── Platform implementation ──────────────────────────────────────────────────
  late final CameraServicePlatform _platformImpl;
  bool _platformImplCreated = false;

  String? _cameraError;

  // ── Public Getters ────────────────────────────────────────────────────────────
  bool get isStreaming => _isStreaming;
  bool get isDetecting => _isDetecting;
  bool get isPermissionPending => _isPermissionPending;
  bool get isFrontCamera => _isFrontCamera;
  int get frameWidth => _targetWidth;
  int get frameHeight => _targetHeight;
  double get currentFps => _currentFps;
  double get avgDetectionLatencyMs => _avgDetectionLatencyMs;
  String? get cameraError => (_platformImplCreated && _platformImpl.lastError != null)
      ? _platformImpl.lastError
      : _cameraError;
  dynamic get mobileController =>
      _platformImplCreated ? _platformImpl.mobileController : null;
  dynamic get webVideoElement =>
      _platformImplCreated ? _platformImpl.webVideoElement : null;

  /// Registers a callback that fires automatically when the browser permission
  /// prompt is accepted (camera permission changes from 'prompt' to 'granted').
  void setOnPermissionGranted(VoidCallback cb) {
    if (_platformImplCreated) _platformImpl.setOnPermissionGranted(cb);
  }

  // ── Initialize ───────────────────────────────────────────────────────────────

  Future<bool> initialize({
    required bool frontCamera,
    required int width,
    required int height,
    required Function(Uint8List bytes, int width, int height, int rotation) onFrame,
    Function(double fps, double latencyMs)? onTelemetry,
  }) async {
    _isFrontCamera = frontCamera;
    _targetWidth = width;
    _targetHeight = height;
    _onFrame = onFrame;
    _onTelemetry = onTelemetry;
    _frameCount = 0;
    _lastFpsTime = DateTime.now().millisecondsSinceEpoch;
    _currentFps = 0.0;
    _avgDetectionLatencyMs = 0.0;

    _platform = kIsWeb ? CameraPlatform.web : CameraPlatform.mobile;

    try {
      _platformImpl = CameraServicePlatform.instance;
      _platformImplCreated = true;
    } catch (e) {
      debugPrint('[CameraService] ⚠️ Platform impl not registered, using fallback: $e');
      _platformImpl = _FallbackCameraPlatform();
      _platformImplCreated = true;
    }

    // Register permission granted callback on web
    if (kIsWeb) {
      _platformImpl.setOnPermissionGranted(() {
        _isPermissionPending = false;
        isPermissionPendingNotifier.value = false;
        // Auto-retry initialization when permission is granted
        initialize(
          frontCamera: _isFrontCamera,
          width: _targetWidth,
          height: _targetHeight,
          onFrame: _onFrame!,
          onTelemetry: _onTelemetry,
        );
      });
    }

    final ok = await _platformImpl.initialize(
      frontCamera: frontCamera,
      width: width,
      height: height,
      onFrame: _onPlatformFrame,
      onTelemetry: _onCameraTelemetry,
    );

    if (ok) {
      _isStreaming = true;
      _isPermissionPending = false;
      isPermissionPendingNotifier.value = false;
      debugPrint('[CameraService] ✅ Streaming started (${_platform.name}, ${width}x$height)');
    } else {
      debugPrint('[CameraService] ❌ Initialization failed: ${_platformImpl.lastError}');
    }

    return ok;
  }

  void _onPlatformFrame(Uint8List bytes, int width, int height, int rotation) {
    if (!_isStreaming || _onFrame == null) return;

    _onFrame?.call(bytes, width, height, rotation);

    _frameCount++;
    final now = DateTime.now().millisecondsSinceEpoch;
    if (now - _lastFpsTime >= 1000) {
      final elapsed = now - _lastFpsTime;
      _currentFps = _frameCount * 1000 / elapsed;
      _frameCount = 0;
      _lastFpsTime = now;
      _onTelemetry?.call(_currentFps, _avgDetectionLatencyMs);
      debugPrint('[CVPipeline] FPS: ${_currentFps.toStringAsFixed(1)} | Detection Latency: ${_avgDetectionLatencyMs.toStringAsFixed(1)}ms');
    }
  }

  void _onCameraTelemetry(double fps, double latencyMs) {
    _currentFps = fps;
  }

  Future<bool> flipCamera() async {
    _isStreaming = false;
    if (_platformImplCreated) {
      await _platformImpl.dispose();
      _platformImplCreated = false;
    }

    return await initialize(
      frontCamera: !_isFrontCamera,
      width: _targetWidth,
      height: _targetHeight,
      onFrame: _onFrame!,
      onTelemetry: _onTelemetry,
    );
  }

  Future<void> toggleTorch() async {
    if (_platformImplCreated) await _platformImpl.toggleTorch();
  }

  void setDetecting(bool detecting) {
    _isDetecting = detecting;
    isDetectingNotifier.value = detecting;
    if (_platformImplCreated) _platformImpl.setDetecting(detecting);
    debugPrint('[CameraService] isDetecting → $detecting');
  }

  /// Comprehensive camera health check diagnostic method
  Future<Map<String, dynamic>> runCameraHealthCheck() async {
    final platformHealth = _platformImplCreated
        ? await _platformImpl.runHealthCheck()
        : <String, dynamic>{};

    final health = <String, dynamic>{
      'isCameraStreaming': _isStreaming,
      'activeFps': _currentFps,
      'isLandmarkPipelineConnected': _onFrame != null && _isDetecting,
      'platform': _platform.name,
      'resolution': '${_targetWidth}x$_targetHeight',
      'isFrontCamera': _isFrontCamera,
      'isDetecting': _isDetecting,
      'avgDetectionLatencyMs': _avgDetectionLatencyMs,
      ...platformHealth,
    };

    debugPrint('[CameraService] 🏥 Camera Health Check: $health');
    return health;
  }

  void updateDetectionLatency(double latencyMs) {
    _avgDetectionLatencyMs = _avgDetectionLatencyMs * 0.9 + latencyMs * 0.1;
  }

  Future<void> dispose() async {
    _isStreaming = false;
    _isDetecting = false;
    isDetectingNotifier.value = false;
    if (_platformImplCreated) {
      await _platformImpl.dispose();
      _platformImplCreated = false;
    }
    _onFrame = null;
    _onTelemetry = null;
    debugPrint('[CameraService] Disposed');
  }
}

/// ─────────────────────────────────────────────────────────────────────────────
/// CameraServicePlatform — Abstract platform interface with SAFE FALLBACK
/// ─────────────────────────────────────────────────────────────────────────────

abstract class CameraServicePlatform extends PlatformInterface {
  CameraServicePlatform() : super(token: _token);

  static final Object _token = Object();
  static CameraServicePlatform _instance = _FallbackCameraPlatform();

  static CameraServicePlatform get instance => _instance;
  static set instance(CameraServicePlatform instance) {
    PlatformInterface.verifyToken(instance, _token);
    _instance = instance;
  }

  dynamic get mobileController;
  dynamic get webVideoElement;
  String? get lastError => null;

  /// Override in platform impls that support permission watching.
  void setOnPermissionGranted(VoidCallback cb) {}

  Future<bool> initialize({
    required bool frontCamera,
    required int width,
    required int height,
    required Function(Uint8List bytes, int width, int height, int rotation) onFrame,
    required Function(double fps, double latencyMs) onTelemetry,
  });

  Future<void> toggleTorch();
  void setDetecting(bool detecting);
  Future<Map<String, dynamic>> runHealthCheck();
  Future<void> dispose();
}

/// ─────────────────────────────────────────────────────────────────────────────
/// _FallbackCameraPlatform — Safe no-op implementation to prevent UnimplementedError
/// ─────────────────────────────────────────────────────────────────────────────
class _FallbackCameraPlatform extends CameraServicePlatform {
  @override
  dynamic get mobileController => null;

  @override
  dynamic get webVideoElement => null;

  @override
  Future<bool> initialize({
    required bool frontCamera,
    required int width,
    required int height,
    required Function(Uint8List bytes, int width, int height, int rotation) onFrame,
    required Function(double fps, double latencyMs) onTelemetry,
  }) async {
    debugPrint('[CameraService] ⚠️ Using fallback platform (no impl registered)');
    return false;
  }

  @override
  Future<void> toggleTorch() async {}

  @override
  Future<Map<String, dynamic>> runHealthCheck() async {
    return {
      'isCameraStreaming': false,
      'activeFps': 0.0,
      'isLandmarkPipelineConnected': false,
      'platform': 'fallback',
    };
  }

  @override
  void setDetecting(bool detecting) {}

  @override
  Future<void> dispose() async {}
}