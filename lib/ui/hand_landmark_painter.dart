import 'dart:math';
import 'package:flutter/material.dart';
import '../../core/normalization.dart';
import '../../core/gesture_fsm.dart';

/// MediaPipe 21-hand skeleton joint connections
const List<List<int>> kHandSkeletonConnections = [
  // Wrist to Palm / Thumb
  [0, 1], [1, 2], [2, 3], [3, 4],     // Thumb
  [0, 5], [5, 6], [6, 7], [7, 8],     // Index
  [0, 9], [9, 10], [10, 11], [11, 12], // Middle
  [0, 13], [13, 14], [14, 15], [15, 16], // Ring
  [0, 17], [17, 18], [18, 19], [19, 20], // Pinky
  // Palm cross-mesh
  [5, 9], [9, 13], [13, 17], [0, 17], [1, 5]
];

/// Finger tip landmark indices
const Set<int> kFingerTips = {4, 8, 12, 16, 20};

/// MCP (Metacarpophalangeal) joint indices
const Set<int> kMcpJoints = {5, 9, 13, 17};

/// PIP (Proximal Interphalangeal) joint indices
const Set<int> kPipJoints = {6, 10, 14, 18};

/// ─────────────────────────────────────────────────────────────────────────────
/// HandLandmarkPainter — Real-Time Visual Overlay for Active CV Pipeline
///
/// Renders:
///   a) Bounding Box around detected hand (cyan, animated pulse)
///   b) All 21 joint landmark points (color-coded by anatomical type)
///   c) Bone connection lines (skeleton framework) linking Wrist → MCP → PIP → Fingertips
///   d) Confidence/gesture state indicator
///   e) FPS & Latency telemetry HUD
///
/// Provides immediate visual proof that camera feed is actively tracking joints.
/// ─────────────────────────────────────────────────────────────────────────────
class HandLandmarkPainter extends CustomPainter {
  final List<Landmark3D> landmarks;
  final bool isFrontCamera;
  final Rect? cutoutRect;
  final double currentFps;
  final double avgLatencyMs;
  final bool isHandDetected;

  /// True when the camera/pipeline is actively delivering frames.
  /// False when the stream has stalled (sets overlay to warning state).
  final bool isDetecting;

  final GestureState? gestureState;
  final double animationProgress; // 0..1 looping for pulse effects

  const HandLandmarkPainter({
    required this.landmarks,
    this.isFrontCamera = true,
    this.cutoutRect,
    this.currentFps = 0.0,
    this.avgLatencyMs = 0.0,
    this.isHandDetected = false,
    this.isDetecting = true,
    this.gestureState,
    this.animationProgress = 0.0,
  });

  @override
  void paint(Canvas canvas, Size size) {
    if (landmarks.length != 21) {
      _drawNoHandState(canvas, size);
      return;
    }

    final bounds = cutoutRect ?? Rect.fromLTWH(0, 0, size.width, size.height);

    // Convert normalized (0..1) coordinates to viewport/cutout canvas
    final List<Offset> pts = landmarks.map((lm) {
      final double normX = lm.x.clamp(0.0, 1.0);
      final double normY = lm.y.clamp(0.0, 1.0);

      // Mirror horizontally for selfie front camera
      final double pixelX = isFrontCamera
          ? bounds.left + (1.0 - normX) * bounds.width
          : bounds.left + normX * bounds.width;
      final double pixelY = bounds.top + normY * bounds.height;

      return Offset(pixelX, pixelY);
    }).toList();

    // ─── 1. BOUNDING BOX (Animated Pulse) ───
    _drawBoundingBox(canvas, pts, bounds);

    // ─── 2. SKELETON BONES (Wrist → MCP → PIP → DIP → Tip) ───
    _drawSkeleton(canvas, pts);

    // ─── 3. LANDMARK POINTS (Color-coded by type) ───
    _drawLandmarks(canvas, pts);

    // ─── 4. HUD: FPS, Latency, Gesture State ───
    _drawHUD(canvas, size, bounds);
  }

  void _drawNoHandState(Canvas canvas, Size size) {
    final center = Offset(size.width / 2, size.height / 2);
    final radius = min(size.width, size.height) * 0.28;

    // Ring colour: cyan = searching, orange = stream stalled
    final ringColor = isDetecting
        ? const Color(0xFF00F0FF)
        : const Color(0xFFFF8C00);

    // Pulsing animated ring
    final pulseRadius = radius * (0.88 + 0.12 * sin(animationProgress * 2 * pi));
    canvas.drawCircle(
      center,
      pulseRadius,
      Paint()
        ..color = ringColor.withValues(alpha: 0.25)
        ..style = PaintingStyle.fill,
    );
    canvas.drawCircle(
      center,
      pulseRadius,
      Paint()
        ..color = ringColor.withValues(alpha: 0.7)
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2.0,
    );

    // Status label
    final label = isDetecting ? 'SCANNING FOR HAND...' : '⚠ STREAM STALLED';
    final labelPainter = TextPainter(
      text: TextSpan(
        text: label,
        style: TextStyle(
          fontFamily: 'FiraCode',
          color: ringColor,
          fontSize: 12,
          fontWeight: FontWeight.bold,
          letterSpacing: 1.6,
        ),
      ),
      textDirection: TextDirection.ltr,
    );
    labelPainter.layout();
    labelPainter.paint(
      canvas,
      Offset(
        center.dx - labelPainter.width / 2,
        center.dy + pulseRadius + 12,
      ),
    );

    // Always show the HUD in no-hand state too (FPS still useful for diagnostics)
    _drawHUD(canvas, size, Rect.fromLTWH(0, 0, size.width, size.height));
  }

  void _drawBoundingBox(Canvas canvas, List<Offset> pts, Rect bounds) {
    // Calculate hand bounding box from landmarks
    double minX = pts.map((p) => p.dx).reduce(min);
    double maxX = pts.map((p) => p.dx).reduce(max);
    double minY = pts.map((p) => p.dy).reduce(min);
    double maxY = pts.map((p) => p.dy).reduce(max);

    // Add padding
    const padding = 20.0;
    minX = max(minX - padding, bounds.left);
    maxX = min(maxX + padding, bounds.right);
    minY = max(minY - padding, bounds.top);
    maxY = min(maxY + padding, bounds.bottom);

    final boxRect = Rect.fromLTRB(minX, minY, maxX, maxY);

    // Animated pulse effect
    final pulseScale = 1.0 + 0.02 * sin(animationProgress * 2 * pi);
    final pulseRect = Rect.fromCenter(
      center: boxRect.center,
      width: boxRect.width * pulseScale,
      height: boxRect.height * pulseScale,
    );

    // Outer glow
    final glowPaint = Paint()
      ..color = const Color(0xFF00F0FF).withValues(alpha: 0.3)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 8.0
      ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 12);
    canvas.drawRect(pulseRect, glowPaint);

    // Main box
    final boxPaint = Paint()
      ..color = isHandDetected ? const Color(0xFF00FF66) : const Color(0xFF00F0FF)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2.5;
    canvas.drawRect(boxRect, boxPaint);

    // Corner accents
    final cornerPaint = Paint()
      ..color = isHandDetected ? const Color(0xFF00FF66) : const Color(0xFF00F0FF)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 3.0
      ..strokeCap = StrokeCap.round;

    const cornerLen = 25.0;
    final corners = [
      // Top-left
      [Offset(boxRect.left, boxRect.top + cornerLen), Offset(boxRect.left, boxRect.top), Offset(boxRect.left + cornerLen, boxRect.top)],
      // Top-right
      [Offset(boxRect.right - cornerLen, boxRect.top), Offset(boxRect.right, boxRect.top), Offset(boxRect.right, boxRect.top + cornerLen)],
      // Bottom-left
      [Offset(boxRect.left, boxRect.bottom - cornerLen), Offset(boxRect.left, boxRect.bottom), Offset(boxRect.left + cornerLen, boxRect.bottom)],
      // Bottom-right
      [Offset(boxRect.right - cornerLen, boxRect.bottom), Offset(boxRect.right, boxRect.bottom), Offset(boxRect.right, boxRect.bottom - cornerLen)],
    ];

    for (final corner in corners) {
      final path = Path()
        ..moveTo(corner[0].dx, corner[0].dy)
        ..lineTo(corner[1].dx, corner[1].dy)
        ..lineTo(corner[2].dx, corner[2].dy);
      canvas.drawPath(path, cornerPaint);
    }

    // Confidence label
    final label = isHandDetected ? 'HAND LOCKED' : 'SEARCHING...';
    final labelPainter = TextPainter(
      text: TextSpan(
        text: label,
        style: const TextStyle(
          fontFamily: 'FiraCode',
          color: Color(0xFF00F0FF),
          fontSize: 10,
          fontWeight: FontWeight.bold,
          letterSpacing: 1.5,
        ),
      ),
      textDirection: TextDirection.ltr,
    );
    labelPainter.layout();
    labelPainter.paint(
      canvas,
      Offset(boxRect.left, boxRect.top - 20),
    );
  }

  void _drawSkeleton(Canvas canvas, List<Offset> pts) {
    // ─── Glowing Cyan Inner Palm Polygon Lines (Wrist 0 + MCP Pivots 1, 5, 9, 13, 17) ───
    const innerPalmPolygonConnections = [
      [0, 1], [0, 5], [0, 9], [0, 13], [0, 17],
      [1, 5], [5, 9], [9, 13], [13, 17], [1, 17]
    ];

    final innerPalmGlow = Paint()
      ..color = const Color(0xFF00FFCC)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 6.0
      ..strokeCap = StrokeCap.round
      ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 10);

    final innerPalmCyanPaint = Paint()
      ..color = const Color(0xFF00F0FF)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 3.5
      ..strokeCap = StrokeCap.round;

    for (final conn in innerPalmPolygonConnections) {
      final p1 = pts[conn[0]];
      final p2 = pts[conn[1]];
      canvas.drawLine(p1, p2, innerPalmGlow);
      canvas.drawLine(p1, p2, innerPalmCyanPaint);
    }

    // Glow layer (behind full skeleton)
    final boneGlow = Paint()
      ..color = const Color(0xFF00FF66)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 4.0
      ..strokeCap = StrokeCap.round
      ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 6);

    // Core bone layer (front)
    final bonePaint = Paint()
      ..color = const Color(0xFF00F0FF)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2.0
      ..strokeCap = StrokeCap.round;

    for (final connection in kHandSkeletonConnections) {
      final p1 = pts[connection[0]];
      final p2 = pts[connection[1]];

      // Draw glow first
      canvas.drawLine(p1, p2, boneGlow);
      // Draw core
      canvas.drawLine(p1, p2, bonePaint);
    }

    // Palm center crosshair (Wrist → Middle MCP axis)
    final wrist = pts[0];
    final middleMcp = pts[9];
    final axisPaint = Paint()
      ..color = const Color(0xFF00F0FF).withValues(alpha: 0.5)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.5
      ..strokeCap = StrokeCap.round;
    canvas.drawLine(wrist, middleMcp, axisPaint);
  }

  void _drawLandmarks(Canvas canvas, List<Offset> pts) {
    const innerPalmIndices = {0, 1, 5, 9, 13, 17};

    for (int i = 0; i < 21; i++) {
      final pt = pts[i];
      final isTip = kFingerTips.contains(i);
      final isInnerPalm = innerPalmIndices.contains(i);
      final isWrist = i == 0;

      double radius;
      Color coreColor;
      Color glowColor;

      if (isWrist) {
        // Wrist (0) - Primary structural node, largest glowing cyan
        radius = 10.0;
        coreColor = const Color(0xFF00F0FF);
        glowColor = const Color(0xFF00FFCC);
      } else if (isInnerPalm) {
        // Inner Palm MCP Structural Nodes (1, 5, 9, 13, 17) - Bright glowing cyan/magenta
        radius = 8.0;
        coreColor = const Color(0xFF00F0FF);
        glowColor = const Color(0xFFFF00A0);
      } else if (isTip) {
        // Fingertips - bright cyan
        radius = 7.0;
        coreColor = const Color(0xFF00FFFF);
        glowColor = const Color(0xFF00FFFF);
      } else {
        // DIP / PIP / other joints - subtle white/cyan
        radius = 4.5;
        coreColor = Colors.white;
        glowColor = Colors.white70;
      }

      // Outer Glow
      final glowPaint = Paint()
        ..color = glowColor
        ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 8);
      canvas.drawCircle(pt, radius + 4.0, glowPaint);

      // Inner Core
      final corePaint = Paint()..color = coreColor;
      canvas.drawCircle(pt, radius, corePaint);

      // Inner highlight for inner palm nodes
      if (isInnerPalm) {
        final highlight = Paint()..color = Colors.white;
        canvas.drawCircle(pt, radius * 0.45, highlight);
      }
    }

    // Draw landmark indices for debugging (tiny text)
    if (currentFps > 0) {
      final textStyle = const TextStyle(
        fontFamily: 'FiraCode',
        color: Colors.white54,
        fontSize: 7,
        height: 1.0,
      );
      for (int i = 0; i < 21; i++) {
        final painter = TextPainter(
          text: TextSpan(text: '$i', style: textStyle),
          textDirection: TextDirection.ltr,
        );
        painter.layout();
        painter.paint(canvas, pts[i] + const Offset(4, -4));
      }
    }
  }

  void _drawHUD(Canvas canvas, Size size, Rect bounds) {
    // Top-left HUD panel
    final hudPaint = Paint()
      ..color = const Color(0xFF0B0E14).withValues(alpha: 0.85)
      ..style = PaintingStyle.fill;

    final hudRect = Rect.fromLTWH(12, 12, 220, 90);
    canvas.drawRect(hudRect, hudPaint);

    final borderPaint = Paint()
      ..color = const Color(0xFF00F0FF).withValues(alpha: 0.4)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.0;
    canvas.drawRect(hudRect, borderPaint);

    // HUD Text
    final textStyle = const TextStyle(
      fontFamily: 'FiraCode',
      color: Colors.white,
      fontSize: 11,
      height: 1.4,
    );

    final lines = [
      'FPS: ${currentFps.toStringAsFixed(1)}',
      'Latency: ${avgLatencyMs.toStringAsFixed(1)}ms',
      'Landmarks: ${landmarks.length}',
      'Gesture: ${gestureState?.name ?? 'N/A'}',
      'Status: ${isHandDetected ? 'TRACKING' : 'LOST'}',
    ];

    for (int i = 0; i < lines.length; i++) {
      final painter = TextPainter(
        text: TextSpan(
          text: lines[i],
          style: textStyle.copyWith(
            color: i == 4 ? (isHandDetected ? const Color(0xFF00FF66) : Colors.redAccent) : Colors.white,
          ),
        ),
        textDirection: TextDirection.ltr,
      );
      painter.layout();
      painter.paint(canvas, Offset(hudRect.left + 8, hudRect.top + 6 + i * 16));
    }

    // Bottom-right coordinate system indicator
    _drawCoordinateAxes(canvas, size);
  }

  void _drawCoordinateAxes(Canvas canvas, Size size) {
    const axisLen = 40.0;
    const margin = 20.0;
    final origin = Offset(size.width - margin - axisLen, size.height - margin - axisLen);

    // X axis (Red)
    final xPaint = Paint()
      ..color = Colors.redAccent
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2.5
      ..strokeCap = StrokeCap.round;
    canvas.drawLine(origin, origin + const Offset(axisLen, 0), xPaint);
    _drawArrowHead(canvas, origin + const Offset(axisLen, 0), const Offset(-1, 0), xPaint);

    // Y axis (Green)
    final yPaint = Paint()
      ..color = Colors.greenAccent
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2.5
      ..strokeCap = StrokeCap.round;
    canvas.drawLine(origin, origin + const Offset(0, -axisLen), yPaint);
    _drawArrowHead(canvas, origin + const Offset(0, -axisLen), const Offset(0, 1), yPaint);

    // Labels (X axis, Y axis)
    TextPainter(text: const TextSpan(text: 'X', style: TextStyle(color: Colors.redAccent, fontSize: 9, fontFamily: 'FiraCode')), textDirection: TextDirection.ltr)..layout()..paint(canvas, origin + const Offset(axisLen + 4, 4));
    TextPainter(text: const TextSpan(text: 'Y', style: TextStyle(color: Colors.greenAccent, fontSize: 9, fontFamily: 'FiraCode')), textDirection: TextDirection.ltr)..layout()..paint(canvas, origin + const Offset(-12, -axisLen - 8));
  }

  void _drawArrowHead(Canvas canvas, Offset tip, Offset direction, Paint paint) {
    const headLen = 8.0;
    const headAngle = pi / 6;
    final angle = atan2(direction.dy, direction.dx);
    final p1 = tip + Offset(headLen * cos(angle + headAngle), headLen * sin(angle + headAngle));
    final p2 = tip + Offset(headLen * cos(angle - headAngle), headLen * sin(angle - headAngle));
    final path = Path()..moveTo(tip.dx, tip.dy)..lineTo(p1.dx, p1.dy)..lineTo(p2.dx, p2.dy)..close();
    canvas.drawPath(path, paint..style = PaintingStyle.fill);
  }

  @override
  bool shouldRepaint(covariant HandLandmarkPainter oldDelegate) {
    return true; // Always repaint canvas whenever landmark coordinates update
  }
}