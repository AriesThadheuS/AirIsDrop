import 'dart:async';
import 'dart:html' as html;
import 'package:flutter/foundation.dart';
import 'camera_service.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// CameraServiceWeb — Hardened Web Camera Implementation
///
/// Architecture:
///   1. Pre-queries the Permissions API via dart:html to distinguish "prompt" vs "denied".
///   2. On "prompt": marks permission pending and watches for grant.
///   3. On "denied": returns false immediately; sets clear permission error.
///   4. On grant: auto-fires onPermissionGranted callback so UI can retry.
///   5. Fallback constraint chain: strict → generic if NotReadableError.
/// ─────────────────────────────────────────────────────────────────────────────
class CameraServiceWeb extends CameraServicePlatform {
  html.VideoElement? _videoElement;
  html.MediaStream? _mediaStream;
  html.CanvasElement? _captureCanvas;
  html.CanvasRenderingContext2D? _captureContext;
  int? _animationFrameId;
  bool _isDetecting = false;
  bool _disposed = false;
  String? _lastError;

  /// Called automatically when the browser permission changes to 'granted'.
  /// Screens listen to this to auto-reinitialize without user clicking Retry.
  VoidCallback? onPermissionGranted;

  /// Callback for MediaPipe hand landmark results from JS interop.
  Function(List<dynamic> landmarks)? onMediaPipeResults;

  Function(Uint8List bytes, int width, int height, int rotation)? _onFrame;
  Function(double fps, double latencyMs)? _onTelemetry;

  int _frameCount = 0;
  int _lastFpsTime = 0;
  double _currentFps = 0.0;
  double _avgLatencyMs = 0.0;

  StreamSubscription<html.Event>? _permissionSub;

  @override
  dynamic get mobileController => null;

  @override
  dynamic get webVideoElement => _videoElement;

  @override
  String? get lastError => _lastError;

  @override
  void setOnPermissionGranted(VoidCallback cb) {
    onPermissionGranted = cb;
  }

  static void registerWith() {
    CameraServicePlatform.instance = CameraServiceWeb();
    debugPrint('[CameraServiceWeb] ✅ Registered with CameraServicePlatform');
  }

  // ────────────────────────────────────────────────────────────────────────────
  // PERMISSION PRE-QUERY & LISTENER (Native dart:html Permissions API)
  // ────────────────────────────────────────────────────────────────────────────

  /// Queries the Permissions API for the camera permission state.
  /// Returns: 'granted' | 'prompt' | 'denied' | 'unsupported'
  Future<String> _queryCameraPermission() async {
    try {
      final permissions = html.window.navigator.permissions;
      if (permissions == null) return 'unsupported';
      final status = await permissions.query({'name': 'camera'});
      return status.state ?? 'unsupported';
    } catch (e) {
      debugPrint('[CameraServiceWeb] Permissions API unsupported: $e');
      return 'unsupported';
    }
  }

  /// Subscribes to permission change events. Fires [onPermissionGranted] when
  /// the user accepts the browser prompt or re-grants in site settings.
  Future<void> _listenForPermissionGrant() async {
    try {
      final permissions = html.window.navigator.permissions;
      if (permissions == null) return;
      final status = await permissions.query({'name': 'camera'});
      
      _permissionSub?.cancel();
      _permissionSub = status.onChange.listen((event) {
        final state = status.state ?? '';
        debugPrint('[CameraServiceWeb] Permission changed → $state');
        if (state == 'granted') {
          _removePermissionListener();
          onPermissionGranted?.call();
        }
      });
    } catch (e) {
      debugPrint('[CameraServiceWeb] Cannot listen to permission events: $e');
    }
  }

  void _removePermissionListener() {
    _permissionSub?.cancel();
    _permissionSub = null;
  }

  // ────────────────────────────────────────────────────────────────────────────
  // INITIALIZE — with permission-aware flow + constraint fallback
  // ────────────────────────────────────────────────────────────────────────────

  @override
  Future<bool> initialize({
    required bool frontCamera,
    required int width,
    required int height,
    required Function(Uint8List bytes, int width, int height, int rotation)
        onFrame,
    required Function(double fps, double latencyMs) onTelemetry,
  }) async {
    _disposed = false;
    _lastError = null;
    _onFrame = onFrame;
    _onTelemetry = onTelemetry;
    _frameCount = 0;
    _lastFpsTime = DateTime.now().millisecondsSinceEpoch;
    _currentFps = 0.0;
    _avgLatencyMs = 0.0;

    if (html.window.navigator.mediaDevices == null) {
      _lastError = 'Camera not supported by browser. Use HTTPS.';
      debugPrint('[CameraServiceWeb] ❌ mediaDevices API not available.');
      return false;
    }

    // ── Pre-query permission state ───────────────────────────────────────────
    final permState = await _queryCameraPermission();
    debugPrint('[CameraServiceWeb] Camera permission state: $permState');

    if (permState == 'denied') {
      _lastError =
          'Camera permission denied. Please allow camera access in browser address bar.';
      debugPrint('[CameraServiceWeb] Camera permission denied by user.');
      await _listenForPermissionGrant();
      return false;
    }

    if (permState == 'prompt') {
      debugPrint(
          '[CameraServiceWeb] Permission prompt pending — watching for grant...');
      await _listenForPermissionGrant();
    }

    // ── Setup video element ──────────────────────────────────────────────────
    _videoElement = html.VideoElement()
      ..autoplay = true
      ..muted = true
      ..style.objectFit = 'cover'
      ..width = width
      ..height = height
      ..style.display = 'none';

    _videoElement!.setAttribute('playsinline', 'true');
    _videoElement!.setAttribute('webkit-playsinline', 'true');

    // ── Constraint fallback chain ────────────────────────────────────────────
    final List<Map<String, dynamic>> constraintChain = [
      {
        'video': {
          'facingMode': frontCamera ? 'user' : 'environment',
          'width': {'ideal': width},
          'height': {'ideal': height},
          'frameRate': {'ideal': 30, 'min': 15},
        },
        'audio': false,
      },
      {'video': true, 'audio': false},
    ];

    for (int attempt = 0; attempt < constraintChain.length; attempt++) {
      try {
        final constraints = constraintChain[attempt];
        debugPrint(
            '[CameraServiceWeb] getUserMedia attempt ${attempt + 1}/${constraintChain.length}...');

        final stream = await html.window.navigator.mediaDevices!
            .getUserMedia(constraints);
        _removePermissionListener(); // grant handled — stop watching
        _mediaStream = stream;
        _videoElement!.srcObject = stream;

        await _videoElement!.play();
        await _waitForVideoReady();

        final actualW =
            _videoElement!.videoWidth > 0 ? _videoElement!.videoWidth : width;
        final actualH =
            _videoElement!.videoHeight > 0 ? _videoElement!.videoHeight : height;

        _captureCanvas = html.CanvasElement(width: actualW, height: actualH);
        _captureContext =
            _captureCanvas!.getContext('2d') as html.CanvasRenderingContext2D?;

        _startWebFrameLoop();

        debugPrint(
            '[CameraServiceWeb] Camera Stream Successfully Attached ($actualW x $actualH @ 30FPS)');
        return true;
      } catch (e) {
        final errStr = e.toString();
        debugPrint('[CameraServiceWeb] Attempt ${attempt + 1} error: $errStr');

        if (errStr.contains('NotAllowedError') ||
            errStr.contains('PermissionDeniedError') ||
            errStr.contains('Permission denied')) {
          _removePermissionListener();
          _lastError =
              'Camera permission denied. Please allow camera access in browser address bar.';
          debugPrint('[CameraServiceWeb] Camera permission denied by user.');
          await _listenForPermissionGrant();
          return false;
        }

        if ((errStr.contains('NotReadableError') ||
                errStr.contains('TrackStartError') ||
                errStr.contains('Could not start video source')) &&
            attempt < constraintChain.length - 1) {
          debugPrint(
              '[CameraServiceWeb] Camera locked — retrying with fallback constraints...');
          await Future.delayed(const Duration(milliseconds: 500));
          continue;
        }

        if (errStr.contains('NotReadableError') ||
            errStr.contains('TrackStartError') ||
            errStr.contains('Could not start video source')) {
          _lastError = 'Camera locked by another application.';
          debugPrint('[CameraServiceWeb] Camera in use by another app.');
        } else {
          _lastError = 'Failed to initialize camera pipeline: $e';
          debugPrint('[CameraServiceWeb] ❌ Init error: $e');
        }
        return false;
      }
    }

    return false;
  }

  // ────────────────────────────────────────────────────────────────────────────
  // HELPERS
  // ────────────────────────────────────────────────────────────────────────────

  Future<void> _waitForVideoReady() async {
    if ((_videoElement?.readyState ?? 0) >= 4) return;

    final completer = Completer<void>();
    late html.EventListener metaListener;
    late html.EventListener errListener;

    metaListener = (_) {
      _videoElement?.removeEventListener('loadedmetadata', metaListener);
      _videoElement?.removeEventListener('error', errListener);
      if (!completer.isCompleted) completer.complete();
    };
    errListener = (_) {
      _videoElement?.removeEventListener('loadedmetadata', metaListener);
      _videoElement?.removeEventListener('error', errListener);
      if (!completer.isCompleted) completer.complete();
    };

    _videoElement!.addEventListener('loadedmetadata', metaListener);
    _videoElement!.addEventListener('error', errListener);

    await completer.future.timeout(const Duration(seconds: 8), onTimeout: () {});
  }

  void _startWebFrameLoop() {
    if (_animationFrameId != null) {
      html.window.cancelAnimationFrame(_animationFrameId!);
    }
    _lastFpsTime = DateTime.now().millisecondsSinceEpoch;
    _frameCount = 0;

    void frameLoop(num time) {
      if (_disposed || _videoElement == null) return;

      if (_isDetecting &&
          (_videoElement!.readyState) >= 3 &&
          _captureContext != null) {
        final w = _videoElement!.videoWidth;
        final h = _videoElement!.videoHeight;
        if (w > 0 && h > 0) {
          if (_captureCanvas!.width != w || _captureCanvas!.height != h) {
            _captureCanvas!.width = w;
            _captureCanvas!.height = h;
          }
          _captureContext!.drawImageScaled(_videoElement!, 0, 0, w, h);
          final imageData = _captureContext!.getImageData(0, 0, w, h);
          final bytes = Uint8List.fromList(imageData.data);
          _onFrame?.call(bytes, w, h, 0);
        }
      }

      _frameCount++;
      final now = DateTime.now().millisecondsSinceEpoch;
      if (now - _lastFpsTime >= 1000) {
        final elapsed = now - _lastFpsTime;
        _currentFps = _frameCount * 1000 / elapsed;

        final droppedFrames = 30 - _frameCount;
        if (kDebugMode && droppedFrames > 5) {
          debugPrint(
              '[CVPipeline] Frame drop detected: $_frameCount/30 FPS (dropped: $droppedFrames)');
        }

        _frameCount = 0;
        _lastFpsTime = now;
        _onTelemetry?.call(_currentFps, _avgLatencyMs);
      }

      if (!_disposed) {
        _animationFrameId = html.window.requestAnimationFrame(frameLoop);
      }
    }

    _animationFrameId = html.window.requestAnimationFrame(frameLoop);
  }

  @override
  Future<void> toggleTorch() async {}

  @override
  void setDetecting(bool detecting) {
    _isDetecting = detecting;
  }

  @override
  Future<Map<String, dynamic>> runHealthCheck() async {
    final ready = (_videoElement?.readyState ?? 0) >= 4;
    return {
      'isCameraStreaming': _mediaStream != null && ready,
      'activeFps': _currentFps,
      'isLandmarkPipelineConnected': _isDetecting && _onFrame != null,
      'videoWidth': _videoElement?.videoWidth ?? 0,
      'videoHeight': _videoElement?.videoHeight ?? 0,
      'lastError': _lastError,
    };
  }

  @override
  Future<void> dispose() async {
    if (_disposed) return;
    _disposed = true;
    _removePermissionListener();
    onPermissionGranted = null;

    if (_animationFrameId != null) {
      html.window.cancelAnimationFrame(_animationFrameId!);
      _animationFrameId = null;
    }
    if (_mediaStream != null) {
      for (final track in _mediaStream!.getTracks()) {
        track.stop();
      }
      _mediaStream = null;
    }
    _videoElement = null;
    _captureCanvas = null;
    _captureContext = null;
    _onFrame = null;
    _onTelemetry = null;
    _isDetecting = false;
  }
}

typedef CameraServiceImpl = CameraServiceWeb;