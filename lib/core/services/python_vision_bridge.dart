// ignore_for_file: avoid_web_libraries_in_flutter, deprecated_member_use, uri_does_not_exist

import 'dart:async';
import 'dart:convert';
import 'package:web/web.dart' as web;
import 'package:flutter/foundation.dart';
import '../js_interop_bridge.dart';

import '../../features/spatial/spatial_service.dart';

// ─────────────────────────────────────────────────────────────────────────────
// PythonVisionBridge
// ─────────────────────────────────────────────────────────────────────────────
//
// Replaces the client-side MediaPipe-in-JS pipeline (web/spatial.js) with a
// lightweight HTML5 Canvas frame sampler that streams compressed WebP frames
// to the Python FastAPI OpenCV + MediaPipe backend over a WebSocket, then
// binds the server's biometric JSON response directly into the SAME
// `SpatialService().handNotifier` that SenderScreen / ReceiverScreen already
// listen to. No changes are required in either screen — this is a drop-in
// alternative data source for `SpatialHandState`.
//
// Pipeline:
//   1. Acquire camera stream via getUserMedia() (same invisible <video>
//      pattern used by web/spatial.js — 1x1px, opacity 0.01, off-screen).
//   2. Every ~66ms (15 FPS) draw the current video frame onto an offscreen
//      <canvas>, encode it as WebP via canvas.toBlob('image/webp', 0.72),
//      and send the raw bytes over the WebSocket as a binary frame.
//   3. Receive the JSON biometric result from the Python backend and update
//      `SpatialService().handNotifier.value` with an equivalent
//      `SpatialHandState`.
//   4. Zero-Trace: the canvas pixel buffer is cleared immediately after each
//      toBlob() call; the Blob itself is transient and garbage-collected by
//      the browser once sent — nothing is persisted to disk, localStorage,
//      or IndexedDB.
//
// Server contract (backend/routers/spatial_stream.py):
//   WS   /ws/spatial-stream/{client_id}
//   send: binary WebP frame bytes
//   recv: JSON { status, landmarks_found, is_open_hand, chirality,
//                biometric_hash, confidence, feature_vector, processing_ms }
//
// Usage (opt-in — mirrors SpatialService's start/stop API):
//   final bridge = PythonVisionBridge();
//   await bridge.start(clientId: sessionId);
//   ...
//   bridge.stop();
// ─────────────────────────────────────────────────────────────────────────────
class PythonVisionBridge {
  PythonVisionBridge._internal();
  static final PythonVisionBridge _instance = PythonVisionBridge._internal();
  factory PythonVisionBridge() => _instance;

  // ── Configuration ───────────────────────────────────────────────────────
  /// Target sampling rate. 15 FPS keeps WebSocket bandwidth low while still
  /// giving the open-hand QR-scanner heuristic enough frames to react within
  /// ~100ms (≈1.5 frames at 15fps).
  static const int _targetFps = 15;
  static const Duration _frameInterval =
      Duration(milliseconds: 1000 ~/ _targetFps);

  /// WebP quality — 0.0 (worst) .. 1.0 (best). 0.72 balances recognisability
  /// of hand geometry against payload size (~15-30 KB per frame at 640x480).
  static const double _webpQuality = 0.72;

  /// Resolve the Python backend's WebSocket base URL.
  /// Override at build time with:
  ///   flutter build web --dart-define=VISION_WS_URL=wss://vision.airisdrop.app
  static const String _visionWsBaseUrl = String.fromEnvironment(
    'VISION_WS_URL',
    defaultValue: 'ws://localhost:8000',
  );

  // ── State ────────────────────────────────────────────────────────────────
  web.HTMLVideoElement? _video;
  web.CanvasElement? _canvas;
  web.CanvasRenderingContext2D? _ctx;
  web.WebSocket? _socket;
  Timer? _sampleTimer;
  web.MediaStream? _activeStream;

  bool _isRunning = false;
  bool _frameInFlight = false;
  String? _clientId;

  /// Exposes the live hand state so UI code (or SpatialService) can read the
  /// bridge's own notifier directly if desired, independent of the shared
  /// SpatialService notifier it also writes into.
  final ValueNotifier<SpatialHandState> handNotifier =
      ValueNotifier<SpatialHandState>(SpatialHandState.initial());

  /// True once the WebSocket handshake to the Python backend has completed.
  bool get isConnected => _socket?.readyState == web.WebSocket.OPEN;

  // ── Public API ───────────────────────────────────────────────────────────

  /// Start the canvas sampler + WebSocket pipeline.
  ///
  /// [clientId] should be the active spatial session ID (or any stable
  /// per-session identifier) — the Python backend keys a dedicated
  /// BiometricVisionEngine instance per client_id so MediaPipe's temporal
  /// tracking state persists across frames within one session.
  Future<void> start({required String clientId}) async {
    if (!kIsWeb) return;
    if (_isRunning) {
      debugPrint('[PythonVisionBridge] Already running — ignoring start()');
      return;
    }

    _clientId = clientId;

    try {
      await _acquireCamera();
      _connectWebSocket(clientId);
      _startSampling();
      _isRunning = true;
      debugPrint(
          '[PythonVisionBridge] ✅ Started — client_id=$clientId, target=${_targetFps}fps');
    } catch (e) {
      debugPrint('[PythonVisionBridge] ❌ start() failed: $e');
      await stop();
    }
  }

  /// Stop sampling, close the WebSocket, release the camera, and wipe the
  /// canvas pixel buffer. Safe to call multiple times.
  Future<void> stop() async {
    _isRunning = false;
    _sampleTimer?.cancel();
    _sampleTimer = null;

    try {
      _socket?.close();
    } catch (_) {}
    _socket = null;

    // Release camera hardware.
    try {
      (_activeStream?.getTracks() as dynamic)?.forEach((t) => (t as dynamic).stop());
    } catch (_) {}
    _activeStream = null;

    if (_video != null && _video!.parentNode != null) {
      try {
        _video!.srcObject = null;
        _video!.remove();
      } catch (_) {}
    }
    _video = null;

    // Zero-Trace: wipe the canvas pixel buffer before dropping the reference.
    _wipeCanvasBuffer();
    _canvas = null;
    _ctx = null;
    _clientId = null;

    // Reset notifiers to the neutral/untracked state.
    handNotifier.value = SpatialHandState.initial();

    debugPrint('[PythonVisionBridge] 🛑 Stopped — camera released, buffers wiped');
  }

  // ── Camera acquisition ──────────────────────────────────────────────────

  Future<void> _acquireCamera() async {
    final mediaDevices = web.window.navigator.mediaDevices;
    if (mediaDevices == null) {
      throw StateError('navigator.mediaDevices unavailable (requires HTTPS or localhost)');
    }

    final dynamic stream = await JsUtilCompat.callMethod(
      mediaDevices,
      'getUserMedia',
      [
        {
          'video': {
            'facingMode': 'user',
            'width': {'ideal': 640},
            'height': {'ideal': 480},
          },
          'audio': false,
        }
      ],
    );

    _activeStream = stream as web.MediaStream?;

    _video = web.HTMLVideoElement()
      ..autoplay = true
      ..muted = true
      ..setAttribute('playsinline', '')
      ..style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;'
          'opacity:0.01;pointer-events:none;z-index:-1000;display:block';

    web.document.body?.append(_video!);
    _video!.srcObject = stream as web.MediaStream?;
    JsUtilCompat.callMethod(_video, 'play', []);

    // Offscreen canvas used purely as a WebP encoding scratch buffer.
    _canvas = (web.HTMLCanvasElement()..width = 640..height = 480);
    _ctx = _canvas!.context2D;
  }

  // ── WebSocket connection ─────────────────────────────────────────────────

  void _connectWebSocket(String clientId) {
    final uri = '$_visionWsBaseUrl/ws/spatial-stream/$clientId';
    final socket = web.WebSocket(uri);
    socket.binaryType = 'arraybuffer';

    socket.onOpen.listen((_) {
      debugPrint('[PythonVisionBridge] 🔌 WebSocket connected: $uri');
    });

    socket.onMessage.listen(_onServerMessage);

    socket.onError.listen((e) {
      debugPrint('[PythonVisionBridge] ⚠️ WebSocket error: $e');
    });

    socket.onClose.listen((e) {
      debugPrint('[PythonVisionBridge] WebSocket closed (code=${e.code})');
      if (_isRunning) {
        // Unexpected close while the bridge should still be running —
        // mark hand as untracked rather than silently freezing the UI.
        handNotifier.value = SpatialHandState.initial();
        SpatialService().handNotifier.value = SpatialHandState.initial();
      }
    });

    _socket = socket;
  }

  // ── Frame sampling loop (15 FPS) ────────────────────────────────────────

  void _startSampling() {
    _sampleTimer?.cancel();
    _sampleTimer = Timer.periodic(_frameInterval, (_) => _captureAndSendFrame());
  }

  Future<void> _captureAndSendFrame() async {
    if (!_isRunning) return;
    if (_frameInFlight) return; // backpressure: skip if previous frame still encoding/sending
    if (_video == null || _ctx == null || _canvas == null) return;
    if (_socket == null || _socket!.readyState != web.WebSocket.OPEN) return;
    if (_video!.videoWidth == 0 || _video!.videoHeight == 0) return;

    _frameInFlight = true;

    try {
      final vw = _video!.videoWidth;
      final vh = _video!.videoHeight;
      if (_canvas!.width != vw || _canvas!.height != vh) {
        _canvas!.width = vw;
        _canvas!.height = vh;
      }

      _ctx!.drawImageScaled(_video!, 0, 0, vw.toDouble(), vh.toDouble());

      // Encode the current canvas frame as a compressed WebP Blob.
      final blob = await _canvasToBlob(_canvas!, 'image/webp', _webpQuality);

      if (blob != null) {
        final bytes = await _blobToArrayBuffer(blob);
        _socket?.send(bytes as dynamic);
      }
    } catch (e) {
      debugPrint('[PythonVisionBridge] Frame capture error: $e');
    } finally {
      // Zero-Trace: clear the canvas pixel buffer immediately after encoding
      // so the raw frame never lingers in memory beyond this single tick.
      _wipeCanvasBuffer();
      _frameInFlight = false;
    }
  }

  /// Wraps `HTMLCanvasElement.toBlob()` (callback-based) in a Future.
  Future<web.Blob?> _canvasToBlob(
    web.CanvasElement canvas,
    String mimeType,
    double quality,
  ) {
    final completer = Completer<web.Blob?>();
    try {
      JsUtilCompat.callMethod(canvas, 'toBlob', [
        JsUtilCompat.allowInterop((dynamic blob) => completer.complete(blob as web.Blob?)),
        mimeType,
        quality,
      ]);
    } catch (e) {
      completer.complete(null);
    }
    return completer.future;
  }

  Future<dynamic> _blobToArrayBuffer(web.Blob blob) {
    final reader = web.FileReader();
    final completer = Completer<dynamic>();
    reader.onLoadEnd.listen((_) => completer.complete(reader.result));
    (reader as dynamic).onerror = JsUtilCompat.allowInterop((dynamic e) => completer.completeError(e));
    reader.readAsArrayBuffer(blob);
    return completer.future;
  }

  void _wipeCanvasBuffer() {
    try {
      _ctx?.clearRect(0, 0, _canvas?.width ?? 0, _canvas?.height ?? 0);
    } catch (_) {}
  }

  // ── Server response handling ────────────────────────────────────────────

  void _onServerMessage(web.MessageEvent event) {
    final raw = (event.data as dynamic)?.toString();
    if (raw == null || raw is! String) return; // backend sends JSON text frames only

    Map<String, dynamic> json;
    try {
      json = jsonDecode(raw) as Map<String, dynamic>;
    } catch (e) {
      debugPrint('[PythonVisionBridge] Malformed server JSON: $e');
      return;
    }

    final status = (json['status'] as String?) ?? 'ERROR';

    // PONG / RESET_OK / UNKNOWN_COMMAND are control acks, not frame results.
    if (status == 'PONG' || status == 'RESET_OK' || status == 'UNKNOWN_COMMAND') {
      return;
    }

    final isTracking = status == 'TRACKING';
    final isOpenHand = (json['is_open_hand'] as bool?) ?? false;
    final chirality  = ((json['chirality'] as String?) ?? 'RIGHT').toUpperCase();
    final biometricHash = (json['biometric_hash'] as String?) ?? '';
    final confidenceRaw = json['confidence'];
    final confidence = confidenceRaw is num
        ? confidenceRaw.toDouble() * (confidenceRaw <= 1.0 ? 100.0 : 1.0)
        : 0.0;
    final featureVector = (json['feature_vector'] as String?) ?? '';

    // The Python backend computes scale-invariant RATIOS, not screen-space
    // palm coordinates, so x/y are preserved from the previous state rather
    // than fabricated. UIs that need an on-screen cursor position should
    // continue to rely on SpatialService's JS-side tracking in parallel, or
    // a future backend revision that also returns the palm centroid.
    final prev = handNotifier.value;

    final next = SpatialHandState(
      x: prev.x,
      y: prev.y,
      isGrabbing: prev.isGrabbing,
      isOpenHand: isOpenHand,
      isTracking: isTracking,
      distance: prev.distance,
      vx: 0.0,
      vy: 0.0,
      isNearEdge: prev.isNearEdge,
      edgeSide: prev.edgeSide,
      chirality: (chirality == 'LEFT' || chirality == 'RIGHT') ? chirality : 'RIGHT',
      biometricHash: biometricHash,
      confidence: confidence,
      featureVector: featureVector,
    );

    handNotifier.value = next;

    // ── Bind directly into the shared SpatialService notifier ──────────────
    // This is the key integration point: SenderScreen and ReceiverScreen
    // already listen to `SpatialService().handNotifier` — writing into it
    // here means neither screen needs a single line changed to consume
    // Python-backend-derived biometric results instead of (or alongside)
    // the JS/MediaPipe pipeline in web/spatial.js.
    SpatialService().handNotifier.value = next;

    final procMs = json['processing_ms'];
    if (procMs is num && procMs > 10) {
      debugPrint(
          '[PythonVisionBridge] ⏱️ processing_ms=$procMs exceeded 10ms target');
    }
  }

  // ── Diagnostics ──────────────────────────────────────────────────────────

  /// Send a lightweight "ping" control message — useful for connection
  /// health checks without pushing a camera frame.
  void ping() {
    if (isConnected) {
      JsUtilCompat.callMethod(_socket, 'send', ['ping']);
    }
  }

  /// Ask the backend to discard its temporal MediaPipe state for this
  /// client_id and start fresh (e.g. after a long idle gap).
  void resetServerState() {
    if (isConnected) {
      JsUtilCompat.callMethod(_socket, 'send', ['reset']);
    }
  }
}
