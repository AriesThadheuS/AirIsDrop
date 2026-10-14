// ignore_for_file: avoid_web_libraries_in_flutter, deprecated_member_use

import 'package:web/web.dart' as web;
import 'package:flutter/foundation.dart';
import '../../core/js_interop_bridge.dart';

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// SpatialEdgeSide â€” Viewport boundary indicator
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
enum SpatialEdgeSide { none, left, right, top, bottom }

SpatialEdgeSide _parseEdgeSide(String? raw) {
  switch (raw) {
    case 'left':   return SpatialEdgeSide.left;
    case 'right':  return SpatialEdgeSide.right;
    case 'top':    return SpatialEdgeSide.top;
    case 'bottom': return SpatialEdgeSide.bottom;
    default:       return SpatialEdgeSide.none;
  }
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// SpatialHandState â€” Real-time 60fps Hand Tracking Snapshot
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
class SpatialHandState {
  final double x;           // Normalised [0..1] Palm Centroid (Landmark P9)
  final double y;           // Normalised [0..1] Palm Centroid (Landmark P9)
  final bool isGrabbing;    // GRAB_FIST gesture active
  final bool isOpenHand;    // OPEN_HAND gesture active (QR scanner style)
  final bool isTracking;    // Hand visible in frame
  final double distance;     // Pinch distance (Landmark P8 to P0 / P4 to P8)
  final double vx;          // X velocity (normalised/s)
  final double vy;          // Y velocity (normalised/s)
  final bool isNearEdge;    // Within 8% of screen boundary
  final SpatialEdgeSide edgeSide;
  final String chirality;   // 'LEFT' or 'RIGHT'
  final String biometricHash;// Sanitised 64-char SHA-256 hash
  final double confidence;   // Biometric confidence percentage (e.g. 98.4)
  final String featureVector;// Normalized 18D ratio vector string

  const SpatialHandState({
    required this.x,
    required this.y,
    required this.isGrabbing,
    this.isOpenHand = false,
    required this.isTracking,
    required this.distance,
    this.vx = 0.0,
    this.vy = 0.0,
    this.isNearEdge = false,
    this.edgeSide = SpatialEdgeSide.none,
    this.chirality = 'RIGHT',
    this.biometricHash = '',
    this.confidence = 0.0,
    this.featureVector = '',
  });

  factory SpatialHandState.initial() => const SpatialHandState(
        x: 0.5,
        y: 0.5,
        isGrabbing: false,
        isOpenHand: false,
        isTracking: false,
        distance: 1.0,
        vx: 0.0,
        vy: 0.0,
        isNearEdge: false,
        edgeSide: SpatialEdgeSide.none,
        chirality: 'RIGHT',
        biometricHash: '',
        confidence: 0.0,
        featureVector: '',
      );

  double get speed {
    final sq = vx * vx + vy * vy;
    return sq <= 0 ? 0.0 : _sqrt(sq);
  }

  static double _sqrt(double v) {
    if (v <= 0) return 0.0;
    double x = v;
    for (int i = 0; i < 6; i++) {
      x = (x + v / x) / 2.0;
    }
    return x;
  }

  bool get isOffScreenTrigger => isGrabbing && isNearEdge;

  @override
  String toString() => 'SpatialHandState('
      'x:${x.toStringAsFixed(3)}, y:${y.toStringAsFixed(3)}, '
      'grab:$isGrabbing, track:$isTracking, '
      'speed:${speed.toStringAsFixed(2)}, edge:$edgeSide)';
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// SpatialService â€” Flutter-to-JavaScript Bridge with Pet-Like Spring Math
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
class SpatialService {
  static final SpatialService _instance = SpatialService._internal();
  factory SpatialService() => _instance;
  SpatialService._internal() {
    _bindJSListener();
  }

  final ValueNotifier<SpatialHandState> handNotifier =
      ValueNotifier<SpatialHandState>(SpatialHandState.initial());

  // Current interpolated position for Pet-like UI attachment
  double _lerpX = 0.5;
  double _lerpY = 0.5;

  double get lerpX => _lerpX;
  double get lerpY => _lerpY;

  /// Spring / Lerp interpolation algorithm: lerp(current, target, alpha=0.20)
  void updateSpringInterpolation(double targetX, double targetY, [double alpha = 0.20]) {
    _lerpX = _lerpX + (targetX - _lerpX) * alpha;
    _lerpY = _lerpY + (targetY - _lerpY) * alpha;
  }

  void _bindJSListener() {
    if (!kIsWeb) return;

    try {
      final onMove = (dynamic event) {
        if (event == null) return;
        final detail = JsUtilCompat.getProperty(event, 'detail');
        if (detail == null) return;

        final x = _safeDouble(detail, 'x', fallback: 0.5);
        final y = _safeDouble(detail, 'y', fallback: 0.5);
        final isGrabbing    = _safeBool(detail, 'isGrabbing');
        final isOpenHand    = _safeBool(detail, 'isOpenHand');
        final isTracking    = _safeBool(detail, 'isTracking');
        final distance      = _safeDouble(detail, 'distance', fallback: 1.0);
        final vx            = _safeDouble(detail, 'vx', fallback: 0.0);
        final vy            = _safeDouble(detail, 'vy', fallback: 0.0);
        final isNearEdge    = _safeBool(detail, 'isNearEdge');
        final edgeSideStr   = _safeString(detail, 'edgeSide');
        final edgeSide      = _parseEdgeSide(edgeSideStr);
        final chirality     = _safeString(detail, 'chirality') ?? 'RIGHT';
        final biometricHash = _safeString(detail, 'biometricHash') ?? '';
        final confidence    = _safeDouble(detail, 'confidence', fallback: 0.0);
        final featureVector = _safeString(detail, 'featureVector') ?? '';

        // Apply Pet-like spring interpolation
        updateSpringInterpolation(x, y, 0.20);

        final next = SpatialHandState(
          x: x,
          y: y,
          isGrabbing: isGrabbing,
          isOpenHand: isOpenHand,
          isTracking: isTracking,
          distance: distance,
          vx: vx,
          vy: vy,
          isNearEdge: isNearEdge,
          edgeSide: edgeSide,
          chirality: chirality,
          biometricHash: biometricHash,
          confidence: confidence,
          featureVector: featureVector,
        );

        final prev = handNotifier.value;
        if (prev.x != next.x ||
            prev.y != next.y ||
            prev.isGrabbing != next.isGrabbing ||
            prev.isOpenHand != next.isOpenHand ||
            prev.isTracking != next.isTracking ||
            prev.biometricHash != next.biometricHash ||
            prev.confidence != next.confidence) {
          handNotifier.value = next;
        }
      };

      JsUtilCompat.callMethod(jsWindow, 'addEventListener', ['spatial_hand_move', JsUtilCompat.allowInterop(onMove)]);
      debugPrint('[SpatialService] Hand landmark bridge ready with Spring Math');
    } catch (e) {
      debugPrint('[SpatialService] Listener binding error: $e');
    }
  }

  void startInvisibleCamera() {
    if (!kIsWeb) return;
    try {
      if (JsUtilCompat.hasProperty(jsWindow, 'startInvisibleSpatialCamera')) {
        JsUtilCompat.callMethod(jsWindow, 'startInvisibleSpatialCamera', []);
        debugPrint('[SpatialService] startInvisibleSpatialCamera() called');
      }
    } catch (e) {
      debugPrint('[SpatialService] startInvisibleCamera exception: $e');
    }
  }

  void stopInvisibleCamera() {
    if (!kIsWeb) return;
    try {
      if (JsUtilCompat.hasProperty(jsWindow, 'stopInvisibleSpatialCamera')) {
        JsUtilCompat.callMethod(jsWindow, 'stopInvisibleSpatialCamera', []);
        debugPrint('[SpatialService] stopInvisibleSpatialCamera() called');
      }
    } catch (e) {
      debugPrint('[SpatialService] stopInvisibleCamera exception: $e');
    }
  }

  static double _safeDouble(dynamic obj, String key, {required double fallback}) {
    try {
      final v = JsUtilCompat.getProperty<dynamic>(obj, key);
      if (v == null) return fallback;
      return (v as num).toDouble();
    } catch (_) {
      return fallback;
    }
  }

  static bool _safeBool(dynamic obj, String key) {
    try {
      final v = JsUtilCompat.getProperty<dynamic>(obj, key);
      if (v == null) return false;
      if (v is bool) return v;
      return v.toString() == 'true';
    } catch (_) {
      return false;
    }
  }

  static String? _safeString(dynamic obj, String key) {
    try {
      final v = JsUtilCompat.getProperty<dynamic>(obj, key);
      if (v == null) return null;
      return v.toString();
    } catch (_) {
      return null;
    }
  }
}
