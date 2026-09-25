import 'package:flutter/material.dart';

/// GPay-style full-screen overlay with a rounded rectangular cutout & laser sweep animation.
class GPayViewfinderOverlayPainter extends CustomPainter {
  final Rect cutoutRect;
  final Color cornerColor;
  final double laserProgress;
  final bool isScanning;

  GPayViewfinderOverlayPainter({
    required this.cutoutRect,
    this.cornerColor = const Color(0xFF00F0FF),
    this.laserProgress = 0.0,
    this.isScanning = true,
  });

  @override
  void paint(Canvas canvas, Size size) {
    final backgroundPath = Path()
      ..addRect(Rect.fromLTWH(0, 0, size.width, size.height));

    final cutoutPath = Path()
      ..addRRect(RRect.fromRectAndRadius(cutoutRect, const Radius.circular(20)));

    final overlayPath = Path.combine(
      PathOperation.difference,
      backgroundPath,
      cutoutPath,
    );

    // 1. Semi-Transparent Dark Scrim outside cutout
    final overlayPaint = Paint()
      ..color = Colors.black.withValues(alpha: 0.65)
      ..style = PaintingStyle.fill;
    canvas.drawPath(overlayPath, overlayPaint);

    // 2. Rounded Border Around Viewfinder Frame
    final borderPaint = Paint()
      ..color = cornerColor.withValues(alpha: 0.8)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2.5;
    canvas.drawRRect(
      RRect.fromRectAndRadius(cutoutRect, const Radius.circular(20)),
      borderPaint,
    );

    // 3. GPay-Style Corner Brackets
    final cornerLength = 28.0;
    final cornerPaint = Paint()
      ..color = cornerColor
      ..style = PaintingStyle.stroke
      ..strokeWidth = 5.0
      ..strokeCap = StrokeCap.round;

    final r = cutoutRect;
    final rad = 20.0;

    // Top-Left Corner
    canvas.drawPath(
      Path()
        ..moveTo(r.left, r.top + rad + cornerLength)
        ..lineTo(r.left, r.top + rad)
        ..arcToPoint(Offset(r.left + rad, r.top), radius: Radius.circular(rad))
        ..lineTo(r.left + rad + cornerLength, r.top),
      cornerPaint,
    );

    // Top-Right Corner
    canvas.drawPath(
      Path()
        ..moveTo(r.right - rad - cornerLength, r.top)
        ..lineTo(r.right - rad, r.top)
        ..arcToPoint(Offset(r.right, r.top + rad), radius: Radius.circular(rad))
        ..lineTo(r.right, r.top + rad + cornerLength),
      cornerPaint,
    );

    // Bottom-Left Corner
    canvas.drawPath(
      Path()
        ..moveTo(r.left, r.bottom - rad - cornerLength)
        ..lineTo(r.left, r.bottom - rad)
        ..arcToPoint(Offset(r.left + rad, r.bottom), radius: Radius.circular(rad))
        ..lineTo(r.left + rad + cornerLength, r.bottom),
      cornerPaint,
    );

    // Bottom-Right Corner
    canvas.drawPath(
      Path()
        ..moveTo(r.right - rad - cornerLength, r.bottom)
        ..lineTo(r.right - rad, r.bottom)
        ..arcToPoint(Offset(r.right, r.bottom - rad), radius: Radius.circular(rad))
        ..lineTo(r.right, r.bottom - rad - cornerLength),
      cornerPaint,
    );

    // 4. ANIMATED LASER LINE SWEEP BEAM (GREEN/CYAN GLOW WITH GRADIENT TRAIL)
    if (isScanning) {
      final laserY = cutoutRect.top + cutoutRect.height * laserProgress;

      // Laser Gradient Trail (behind laser line)
      final trailHeight = 40.0;
      final trailRect = Rect.fromLTRB(
        cutoutRect.left + 4,
        (laserY - trailHeight).clamp(cutoutRect.top + 4, cutoutRect.bottom - 4),
        cutoutRect.right - 4,
        laserY,
      );

      final trailGradient = LinearGradient(
        colors: [
          const Color(0xFF00FF66).withValues(alpha: 0.0),
          const Color(0xFF00FF66).withValues(alpha: 0.35),
        ],
        begin: Alignment.topCenter,
        end: Alignment.bottomCenter,
      );

      final trailPaint = Paint()
        ..shader = trailGradient.createShader(trailRect)
        ..style = PaintingStyle.fill;

      canvas.drawRect(trailRect, trailPaint);

      // Glowing Horizontal Laser Beam Line
      final laserGlow = Paint()
        ..color = const Color(0xFF00FF66)
        ..style = PaintingStyle.stroke
        ..strokeWidth = 4.0
        ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 6);

      final laserLine = Paint()
        ..color = Colors.white
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2.0;

      final p1 = Offset(cutoutRect.left + 8, laserY);
      final p2 = Offset(cutoutRect.right - 8, laserY);

      canvas.drawLine(p1, p2, laserGlow);
      canvas.drawLine(p1, p2, laserLine);
    }
  }

  @override
  bool shouldRepaint(covariant GPayViewfinderOverlayPainter oldDelegate) {
    return oldDelegate.cutoutRect != cutoutRect ||
        oldDelegate.cornerColor != cornerColor ||
        oldDelegate.laserProgress != laserProgress ||
        oldDelegate.isScanning != isScanning;
  }
}
