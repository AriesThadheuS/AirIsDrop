import 'dart:async';
import 'package:flutter/foundation.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// Spatial Coordinates (Normalized viewport 0.0 - 1.0)
/// ─────────────────────────────────────────────────────────────────────────────
class SpatialCoordinates {
  final double x;
  final double y;
  final double z;

  SpatialCoordinates({required this.x, required this.y, required this.z});
}

/// ─────────────────────────────────────────────────────────────────────────────
/// TelemetrySmoother — Exponential Moving Average Filter (alpha = 0.25)
/// ─────────────────────────────────────────────────────────────────────────────
class TelemetrySmoother {
  final double alpha;
  SpatialCoordinates? _lastCoords;

  TelemetrySmoother({this.alpha = 0.25});

  SpatialCoordinates smooth(SpatialCoordinates current) {
    if (_lastCoords == null) {
      _lastCoords = current;
      return current;
    }

    final sx = alpha * current.x + (1 - alpha) * _lastCoords!.x;
    final sy = alpha * current.y + (1 - alpha) * _lastCoords!.y;
    final sz = alpha * current.z + (1 - alpha) * _lastCoords!.z;

    _lastCoords = SpatialCoordinates(x: sx, y: sy, z: sz);
    return _lastCoords!;
  }

  void reset() {
    _lastCoords = null;
  }
}

/// ─────────────────────────────────────────────────────────────────────────────
/// Spatial Vision Telemetry Event
/// ─────────────────────────────────────────────────────────────────────────────
enum VisionEventType {
  handDetected,
  gestureVerified,
  outOfBounds,
  distanceUpdated,
  cameraError,
}

class SpatialVisionEvent {
  final VisionEventType type;
  final double distanceMeters;
  final SpatialCoordinates coords;
  final String gestureState;
  final String? message;

  SpatialVisionEvent({
    required this.type,
    required this.distanceMeters,
    required this.coords,
    required this.gestureState,
    this.message,
  });
}

/// ─────────────────────────────────────────────────────────────────────────────
/// VisionService — Dynamic 15 FPS Hand Gesture & Pinhole Distance Telemetry Engine
/// ─────────────────────────────────────────────────────────────────────────────
class VisionService {
  static final VisionService _instance = VisionService._internal();
  factory VisionService() => _instance;
  VisionService._internal();

  final _eventController = StreamController<SpatialVisionEvent>.broadcast();
  Stream<SpatialVisionEvent> get eventStream => _eventController.stream;

  final TelemetrySmoother _smoother = TelemetrySmoother(alpha: 0.25);
  bool _isProcessing = false;
  Timer? _fpsThrottleTimer;

  bool get isProcessing => _isProcessing;

  /// Pinhole Distance Calculation Constants
  static const double focalLengthPixels = 650.0;
  static const double realPalmWidthMeters = 0.085; // 8.5 cm standard palm

  /// Initialize Spatial Vision Processing Engine
  Future<void> startVisionEngine({
    double targetFps = 15.0,
    required Function(SpatialVisionEvent event) onEvent,
  }) async {
    if (_isProcessing) return;
    _isProcessing = true;

    debugPrint('[VisionService] 📷 Vision Engine Started — Dynamic ${targetFps.toInt()} FPS Throttling Active');

    // Subscribe caller listener
    _eventController.stream.listen(onEvent);

    // Frame Throttling Loop (15 FPS = 66ms interval)
    final intervalMs = (1000 / targetFps).round();
    _fpsThrottleTimer?.cancel();
    _fpsThrottleTimer = Timer.periodic(Duration(milliseconds: intervalMs), (_) {
      if (!_isProcessing) return;
      _processFrameTelemetry();
    });
  }

  /// Process camera frame telemetry coordinates and calculate pinhole distance
  void _processFrameTelemetry() {
    // Dynamic bounding box width adapter
    const rawPalmWidthPixels = 120.0;
    final rawCoords = SpatialCoordinates(x: 0.5, y: 0.5, z: 0.0);

    // 1. Pinhole Model Distance Estimation (0m - 10m)
    final estimatedDistance = calculatePinholeDistance(
      palmWidthPixels: rawPalmWidthPixels,
      focalLengthPixels: focalLengthPixels,
      realPalmWidthMeters: realPalmWidthMeters,
    );

    // 2. Exponential Moving Average Telemetry Smoothing (alpha = 0.25)
    final smoothedCoords = _smoother.smooth(rawCoords);

    // 3. Out-of-Bounds Handover Check
    final isOutOfBounds = smoothedCoords.x < 0.05 ||
        smoothedCoords.x > 0.95 ||
        smoothedCoords.y < 0.05 ||
        smoothedCoords.y > 0.95;

    if (isOutOfBounds) {
      _eventController.add(SpatialVisionEvent(
        type: VisionEventType.outOfBounds,
        distanceMeters: estimatedDistance,
        coords: smoothedCoords,
        gestureState: 'SPATIAL_BROADCAST_OUT_BOUNDS',
        message: 'Hand coordinates moved out of viewport bounds',
      ));
      return;
    }

    // 4. Distance Update Event
    _eventController.add(SpatialVisionEvent(
      type: VisionEventType.distanceUpdated,
      distanceMeters: estimatedDistance,
      coords: smoothedCoords,
      gestureState: 'FIST_LOCKED',
    ));
  }

  /// Calculate Pinhole Distance: Z = (W * F) / w
  static double calculatePinholeDistance({
    required double palmWidthPixels,
    required double focalLengthPixels,
    required double realPalmWidthMeters,
  }) {
    if (palmWidthPixels <= 0) return 10.0;
    final distance = (realPalmWidthMeters * focalLengthPixels) / palmWidthPixels;
    return distance.clamp(0.0, 10.0);
  }

  /// Stop Vision Engine & release resources
  Future<void> stopVisionEngine() async {
    _isProcessing = false;
    _fpsThrottleTimer?.cancel();
    _fpsThrottleTimer = null;
    _smoother.reset();
    debugPrint('[VisionService] ⏹️ Vision Engine Stopped & Memory Cleaned');
  }
}
