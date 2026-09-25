import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:camera/camera.dart';
import 'camera_service.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// CameraServiceMobile — Mobile Implementation using CameraController.startImageStream
/// ─────────────────────────────────────────────────────────────────────────────
class CameraServiceMobile extends CameraServicePlatform {
  CameraController? _controller;
  bool _isDetecting = false;
  bool _processingFrame = false;

  Function(Uint8List bytes, int width, int height, int rotation)? _onFrame;
  Function(double fps, double latencyMs)? _onTelemetry;

  int _frameCount = 0;
  int _lastFpsTime = 0;
  double _currentFps = 0.0;
  double _avgLatencyMs = 0.0;

  @override
  dynamic get mobileController => _controller;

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
    _onFrame = onFrame;
    _onTelemetry = onTelemetry;
    _frameCount = 0;
    _lastFpsTime = DateTime.now().millisecondsSinceEpoch;
    _currentFps = 0.0;
    _avgLatencyMs = 0.0;
    _processingFrame = false;

    try {
      final cameras = await availableCameras();
      if (cameras.isEmpty) {
        debugPrint('[CameraServiceMobile] No cameras found');
        return false;
      }

      final target = cameras.firstWhere(
        (c) => c.lensDirection == (frontCamera ? CameraLensDirection.front : CameraLensDirection.back),
        orElse: () => cameras.first,
      );

      final preset = (width >= 1280) ? ResolutionPreset.high : ResolutionPreset.medium;

      _controller = CameraController(
        target,
        preset,
        enableAudio: false,
        imageFormatGroup: ImageFormatGroup.yuv420,
      );

      await _controller!.initialize();
      await _controller!.startImageStream(_onMobileFrame);

      debugPrint('[CameraServiceMobile] Initialized: ${_controller!.value.previewSize}');
      return true;
    } catch (e) {
      debugPrint('[CameraServiceMobile] Init error: $e');
      return false;
    }
  }

  void _onMobileFrame(CameraImage image) {
    _frameCount++;
    final now = DateTime.now().millisecondsSinceEpoch;
    if (now - _lastFpsTime >= 1000) {
      final elapsed = now - _lastFpsTime;
      _currentFps = _frameCount * 1000 / elapsed;
      _frameCount = 0;
      _lastFpsTime = now;
      _onTelemetry?.call(_currentFps, _avgLatencyMs);
      debugPrint('[CVPipeline] FPS: ${_currentFps.toStringAsFixed(1)} | Detection Latency: ${_avgLatencyMs.toStringAsFixed(1)}ms');
    }

    if (!_isDetecting || _onFrame == null || _processingFrame) return;
    _processingFrame = true;

    final frameStart = now;

    _convertFrameAsync(image).then((frame) {
      if (frame != null && _isDetecting) {
        _onFrame?.call(frame.bytes, frame.width, frame.height, frame.rotation);
        final latency = DateTime.now().millisecondsSinceEpoch - frameStart;
        _avgLatencyMs = _avgLatencyMs * 0.85 + latency * 0.15;
      }
    }).whenComplete(() {
      _processingFrame = false;
    });
  }

  Future<_CapturedFrame?> _convertFrameAsync(CameraImage image) async {
    try {
      if (image.format.group == ImageFormatGroup.yuv420) {
        final yBytes = image.planes[0].bytes;
        final uBytes = image.planes[1].bytes;
        final vBytes = image.planes[2].bytes;
        final yRowStride = image.planes[0].bytesPerRow;
        final uvRowStride = image.planes[1].bytesPerRow;
        final uvPixelStride = image.planes[1].bytesPerPixel ?? 1;
        final w = image.width;
        final h = image.height;

        final rgba = await compute<_YuvParams, Uint8List>(
          _yuv420ToRgbaIsolate,
          _YuvParams(
            yBytes: yBytes,
            uBytes: uBytes,
            vBytes: vBytes,
            yRowStride: yRowStride,
            uvRowStride: uvRowStride,
            uvPixelStride: uvPixelStride,
            width: w,
            height: h,
          ),
        );

        final rotation = _controller?.description.sensorOrientation ?? 0;
        return _CapturedFrame(bytes: rgba, width: w, height: h, rotation: rotation);
      } else if (image.format.group == ImageFormatGroup.bgra8888) {
        final bgra = image.planes[0].bytes;
        final rgba = Uint8List(bgra.length);
        for (int i = 0; i < bgra.length; i += 4) {
          rgba[i] = bgra[i + 2];
          rgba[i + 1] = bgra[i + 1];
          rgba[i + 2] = bgra[i];
          rgba[i + 3] = bgra[i + 3];
        }
        return _CapturedFrame(
          bytes: rgba,
          width: image.width,
          height: image.height,
          rotation: _controller?.description.sensorOrientation ?? 0,
        );
      }
    } catch (e) {
      debugPrint('[CameraServiceMobile] Frame conversion error: $e');
    }
    return null;
  }

  @override
  void setDetecting(bool detecting) {
    _isDetecting = detecting;
    if (!detecting) _processingFrame = false;
  }

  @override
  Future<void> toggleTorch() async {
    if (_controller == null) return;
    try {
      final mode = _controller!.value.flashMode;
      await _controller!.setFlashMode(mode == FlashMode.torch ? FlashMode.off : FlashMode.torch);
    } catch (e) {
      debugPrint('[CameraServiceMobile] Torch error: $e');
    }
  }

  @override
  Future<Map<String, dynamic>> runHealthCheck() async {
    final initialized = _controller?.value.isInitialized ?? false;
    final streaming = _controller?.value.isStreamingImages ?? false;
    return {
      'isCameraStreaming': initialized && streaming,
      'activeFps': _currentFps,
      'isLandmarkPipelineConnected': _isDetecting && _onFrame != null,
      'previewSize': _controller?.value.previewSize?.toString() ?? 'N/A',
    };
  }

  @override
  Future<void> dispose() async {
    _isDetecting = false;
    _processingFrame = false;
    if (_controller != null) {
      try {
        if (_controller!.value.isStreamingImages) {
          await _controller!.stopImageStream();
        }
        await _controller!.dispose();
      } catch (e) {
        debugPrint('[CameraServiceMobile] Dispose error: $e');
      }
      _controller = null;
    }
    _onFrame = null;
    _onTelemetry = null;
  }
}

class _YuvParams {
  final Uint8List yBytes;
  final Uint8List uBytes;
  final Uint8List vBytes;
  final int yRowStride;
  final int uvRowStride;
  final int uvPixelStride;
  final int width;
  final int height;

  const _YuvParams({
    required this.yBytes,
    required this.uBytes,
    required this.vBytes,
    required this.yRowStride,
    required this.uvRowStride,
    required this.uvPixelStride,
    required this.width,
    required this.height,
  });
}

Uint8List _yuv420ToRgbaIsolate(_YuvParams p) {
  final rgba = Uint8List(p.width * p.height * 4);
  int rgbaIdx = 0;

  for (int row = 0; row < p.height; row++) {
    final yRowBase = row * p.yRowStride;
    final uvRowBase = (row >> 1) * p.uvRowStride;

    for (int col = 0; col < p.width; col++) {
      final yVal = p.yBytes[yRowBase + col] & 0xFF;
      final uvIdx = uvRowBase + (col >> 1) * p.uvPixelStride;
      final uVal = p.uBytes[uvIdx] & 0xFF;
      final vVal = p.vBytes[uvIdx] & 0xFF;

      final r = (yVal + 1.402 * (vVal - 128)).clamp(0, 255).toInt();
      final g = (yVal - 0.344136 * (uVal - 128) - 0.714136 * (vVal - 128)).clamp(0, 255).toInt();
      final b = (yVal + 1.772 * (uVal - 128)).clamp(0, 255).toInt();

      rgba[rgbaIdx++] = r;
      rgba[rgbaIdx++] = g;
      rgba[rgbaIdx++] = b;
      rgba[rgbaIdx++] = 255;
    }
  }
  return rgba;
}

class _CapturedFrame {
  final Uint8List bytes;
  final int width;
  final int height;
  final int rotation;

  const _CapturedFrame({
    required this.bytes,
    required this.width,
    required this.height,
    required this.rotation,
  });
}

typedef CameraServiceImpl = CameraServiceMobile;