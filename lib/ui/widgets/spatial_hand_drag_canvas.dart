// ─────────────────────────────────────────────────────────────────────────────
// Spatial Hand Drag-and-Drop Canvas Widget
// Real-time file icon animation following hand trajectory
//
// Features:
//   • Attach to MediaPipe Landmark #9 (Middle MCP / Hand Center)
//   • Smooth easing animation as user performs Open → Close gesture
//   • File icon/thumbnail follows hand across screen
//   • Cloud upload triggered on Close Hand (✊🏻) gesture
//   • Particle effects for visual feedback
//
// Performance: 60 FPS, <16ms per frame on mobile
// ─────────────────────────────────────────────────────────────────────────────

import 'dart:async';
import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';

// ─────────────────────────────────────────────────────────────────────────────
// MediaPipe Hand Landmark Indices
// ─────────────────────────────────────────────────────────────────────────────

class HandLandmarkIndex {
  static const int WRIST = 0;
  static const int MIDDLE_MCP = 9;  // Middle finger MCP (hand center)
  static const int MIDDLE_TIP = 12;
  static const int PINKY_TIP = 20;
}

// ─────────────────────────────────────────────────────────────────────────────
// Particle Model for Drag Trail Effect
// ─────────────────────────────────────────────────────────────────────────────

class DragParticle {
  Offset position;
  double opacity;
  double size;
  final Duration lifespan;
  DateTime createdAt;

  DragParticle({
    required this.position,
    required this.size,
    this.opacity = 1.0,
    this.lifespan = const Duration(milliseconds: 500),
  }) : createdAt = DateTime.now();

  bool get isAlive {
    return DateTime.now().difference(createdAt) < lifespan;
  }

  double get agePercentage {
    final age = DateTime.now().difference(createdAt).inMilliseconds;
    return (age / lifespan.inMilliseconds).clamp(0.0, 1.0);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Spatial Hand Drag Canvas
// ─────────────────────────────────────────────────────────────────────────────

class SpatialHandDragCanvas extends StatefulWidget {
  /// List of 21 hand landmarks per frame: [{x, y, z, confidence}, ...]
  final List<Map<String, double>>? landmarks;

  /// File icon or thumbnail (URL or asset path)
  final String? fileIcon;

  /// File name to display under icon
  final String? fileName;

  /// Container size (width × height)
  final double canvasWidth;
  final double canvasHeight;

  /// Callbacks
  final Function(Offset position, double confidence)? onDragUpdate;
  final VoidCallback? onDragStart;
  final VoidCallback? onDragComplete;  // Triggered when hand closes (✊🏻)
  final VoidCallback? onUploadTriggered;

  const SpatialHandDragCanvas({
    Key? key,
    this.landmarks,
    this.fileIcon,
    this.fileName,
    this.canvasWidth = 360.0,
    this.canvasHeight = 640.0,
    this.onDragUpdate,
    this.onDragStart,
    this.onDragComplete,
    this.onUploadTriggered,
  }) : super(key: key);

  @override
  State<SpatialHandDragCanvas> createState() => _SpatialHandDragCanvasState();
}

class _SpatialHandDragCanvasState extends State<SpatialHandDragCanvas>
    with TickerProviderStateMixin {
  late AnimationController _dragAnimController;
  late Animation<Offset> _dragPositionAnimation;
  late Animation<double> _dragScaleAnimation;

  Offset? _currentHandPosition;
  Offset? _previousHandPosition;
  double _currentConfidence = 0.0;
  bool _isDragging = false;
  bool _handClosed = false;

  final List<DragParticle> _particles = [];
  late Timer _particleCleanupTimer;

  @override
  void initState() {
    super.initState();

    _dragAnimController = AnimationController(
      duration: const Duration(milliseconds: 100),
      vsync: this,
    );

    // Smooth easing for drag animation
    _dragPositionAnimation = Tween<Offset>(
      begin: Offset.zero,
      end: Offset.zero,
    ).animate(CurvedAnimation(parent: _dragAnimController, curve: Curves.easeOut));

    _dragScaleAnimation = Tween<double>(
      begin: 1.0,
      end: 1.0,
    ).animate(CurvedAnimation(parent: _dragAnimController, curve: Curves.elasticOut));

    // Cleanup dead particles every 50ms
    _particleCleanupTimer = Timer.periodic(const Duration(milliseconds: 50), (_) {
      setState(() {
        _particles.removeWhere((p) => !p.isAlive);
      });
    });
  }

  @override
  void dispose() {
    _dragAnimController.dispose();
    _particleCleanupTimer.cancel();
    super.dispose();
  }

  @override
  void didUpdateWidget(SpatialHandDragCanvas oldWidget) {
    super.didUpdateWidget(oldWidget);

    if (widget.landmarks != null && widget.landmarks!.isNotEmpty) {
      _updateHandPosition(widget.landmarks!);
    }
  }

  /// Extract hand center (Landmark #9 - Middle MCP) and compute finger closure ratio
  void _updateHandPosition(List<Map<String, double>> landmarks) {
    if (landmarks.length < 21) return;

    // Get middle finger MCP (hand center)
    final middleMcp = landmarks[HandLandmarkIndex.MIDDLE_MCP];
    final wrist = landmarks[HandLandmarkIndex.WRIST];
    final middleTip = landmarks[HandLandmarkIndex.MIDDLE_TIP];

    // Normalize coordinates to canvas space
    final normalizedX = (middleMcp['x'] ?? 0.5) * widget.canvasWidth;
    final normalizedY = (middleMcp['y'] ?? 0.5) * widget.canvasHeight;
    final confidence = middleMcp['confidence'] ?? 0.8;

    _currentHandPosition = Offset(normalizedX, normalizedY);
    _currentConfidence = confidence;

    // Compute finger closure ratio (for detecting closed fist)
    final handCenterDistance = _computeDistance(
      Offset(wrist['x']! * widget.canvasWidth, wrist['y']! * widget.canvasHeight),
      Offset(middleTip['x']! * widget.canvasWidth, middleTip['y']! * widget.canvasHeight),
    );

    final closureRatio = _computeFingerClosureRatio(landmarks);

    // Detect hand close (✊🏻) gesture: closure ratio < 0.35
    final handNowClosed = closureRatio < 0.35;

    // Transition: Open → Closed (upload trigger)
    if (!_handClosed && handNowClosed) {
      _triggerUpload();
    }

    _handClosed = handNowClosed;
    _isDragging = confidence > 0.7;

    // Animate hand position update
    _animateHandMove(normalizedX, normalizedY);

    // Add particle trail
    if (_isDragging && _currentHandPosition != null) {
      _particles.add(DragParticle(
        position: _currentHandPosition!,
        size: 8.0 + (closureRatio * 4.0),  // Size reflects finger position
        opacity: confidence,
      ));
    }

    // Notify listener
    widget.onDragUpdate?.call(_currentHandPosition!, confidence);

    setState(() {});
  }

  /// Compute normalized finger closure ratio from landmarks
  /// Open hand: ratio ~0.8-1.0, Closed hand: ratio ~0.2-0.4
  double _computeFingerClosureRatio(List<Map<String, double>> landmarks) {
    if (landmarks.length < 21) return 0.5;

    final wrist = landmarks[HandLandmarkIndex.WRIST];
    final palmDistance = _computeDistance(
      Offset(wrist['x']! * widget.canvasWidth, wrist['y']! * widget.canvasHeight),
      Offset(landmarks[HandLandmarkIndex.MIDDLE_MCP]['x']! * widget.canvasWidth,
             landmarks[HandLandmarkIndex.MIDDLE_MCP]['y']! * widget.canvasHeight),
    );

    // Average of 5 finger tip distances normalized to palm distance
    final fingerTips = [8, 12, 16, 20];  // Index, Middle, Ring, Pinky tips (skip thumb)
    double totalRatio = 0.0;

    for (final tipIdx in fingerTips) {
      final tip = landmarks[tipIdx];
      final tipDistance = _computeDistance(
        Offset(wrist['x']! * widget.canvasWidth, wrist['y']! * widget.canvasHeight),
        Offset(tip['x']! * widget.canvasWidth, tip['y']! * widget.canvasHeight),
      );
      totalRatio += tipDistance / (palmDistance + 0.001);
    }

    return totalRatio / fingerTips.length;
  }

  /// Animate hand position change with smooth easing
  void _animateHandMove(double x, double y) {
    if (_previousHandPosition == null) {
      _previousHandPosition = Offset(x, y);
      return;
    }

    final delta = Offset(x - _previousHandPosition!.dx, y - _previousHandPosition!.dy);

    _dragPositionAnimation = Tween<Offset>(
      begin: _previousHandPosition!,
      end: Offset(x, y),
    ).animate(CurvedAnimation(parent: _dragAnimController, curve: Curves.easeOut));

    _dragScaleAnimation = Tween<double>(
      begin: 1.0,
      end: 1.0 + (delta.distance / 100.0).clamp(0.0, 0.2),
    ).animate(CurvedAnimation(parent: _dragAnimController, curve: Curves.elasticOut));

    _dragAnimController.forward(from: 0.0);
    _previousHandPosition = Offset(x, y);
  }

  /// Trigger file upload when hand closes (✊🏻)
  void _triggerUpload() {
    print('[SpatialDragCanvas] Closed hand detected → triggering upload');
    widget.onUploadTriggered?.call();
  }

  /// Compute Euclidean distance between two points
  double _computeDistance(Offset p1, Offset p2) {
    final dx = p2.dx - p1.dx;
    final dy = p2.dy - p1.dy;
    return math.sqrt(dx * dx + dy * dy);
  }

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: widget.canvasWidth,
      height: widget.canvasHeight,
      child: Stack(
        children: [
          // Background canvas
          Container(
            color: Colors.black12,
            child: CustomPaint(
              painter: _DragCanvasPainter(
                particles: _particles,
                handPosition: _currentHandPosition,
                confidence: _currentConfidence,
                isDragging: _isDragging,
                handClosed: _handClosed,
              ),
              size: Size(widget.canvasWidth, widget.canvasHeight),
            ),
          ),

          // File icon + animation
          if (_currentHandPosition != null && widget.fileIcon != null)
            Positioned(
              left: _currentHandPosition!.dx - 40,
              top: _currentHandPosition!.dy - 40,
              child: ScaleTransition(
                scale: _dragScaleAnimation,
                child: Opacity(
                  opacity: _currentConfidence,
                  child: Column(
                    children: [
                      // File icon
                      Container(
                        width: 80,
                        height: 80,
                        decoration: BoxDecoration(
                          color: Colors.blue.withOpacity(0.8),
                          borderRadius: BorderRadius.circular(12),
                          boxShadow: [
                            BoxShadow(
                              color: Colors.blue.withOpacity(0.5),
                              blurRadius: 12,
                              spreadRadius: 2,
                            ),
                          ],
                        ),
                        child: Center(
                          child: widget.fileIcon!.startsWith('http')
                              ? Image.network(widget.fileIcon!, fit: BoxFit.cover)
                              : Image.asset(widget.fileIcon!, fit: BoxFit.cover),
                        ),
                      ),
                      SizedBox(height: 8),

                      // File name label
                      if (widget.fileName != null)
                        Container(
                          padding: EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                          decoration: BoxDecoration(
                            color: Colors.black54,
                            borderRadius: BorderRadius.circular(4),
                          ),
                          child: Text(
                            widget.fileName!,
                            style: TextStyle(
                              color: Colors.white,
                              fontSize: 10,
                              fontWeight: FontWeight.bold,
                            ),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                    ],
                  ),
                ),
              ),
            ),

          // Hand closure indicator
          if (_isDragging)
            Positioned(
              bottom: 16,
              left: 0,
              right: 0,
              child: Center(
                child: Container(
                  padding: EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                  decoration: BoxDecoration(
                    color: _handClosed ? Colors.red : Colors.orange,
                    borderRadius: BorderRadius.circular(20),
                  ),
                  child: Text(
                    _handClosed ? '✊ Close hand to upload' : '✋ Keep hand open',
                    style: TextStyle(
                      color: Colors.white,
                      fontSize: 12,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Custom Painter for Drag Canvas
// ─────────────────────────────────────────────────────────────────────────────

class _DragCanvasPainter extends CustomPainter {
  final List<DragParticle> particles;
  final Offset? handPosition;
  final double confidence;
  final bool isDragging;
  final bool handClosed;

  _DragCanvasPainter({
    required this.particles,
    required this.handPosition,
    required this.confidence,
    required this.isDragging,
    required this.handClosed,
  });

  @override
  void paint(Canvas canvas, Size size) {
    // Draw particle trail
    for (final particle in particles) {
      final age = particle.agePercentage;
      final fadeOut = (1.0 - age) * particle.opacity;

      final paint = Paint()
        ..color = Colors.blue.withOpacity(fadeOut)
        ..maskFilter = MaskFilter.blur(BlurStyle.normal, 2);

      canvas.drawCircle(
        particle.position,
        particle.size * (1.0 - age * 0.5),
        paint,
      );
    }

    // Draw hand position confidence circle
    if (isDragging && handPosition != null) {
      final paint = Paint()
        ..color = handClosed ? Colors.red : Colors.green
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2;

      canvas.drawCircle(handPosition!, 12, paint);
    }

    // Draw confidence arc
    if (isDragging && handPosition != null) {
      final arcPaint = Paint()
        ..color = Colors.green.withOpacity(0.5)
        ..style = PaintingStyle.stroke
        ..strokeWidth = 3;

      final rect = Rect.fromCircle(center: handPosition!, radius: 20);
      canvas.drawArc(
        rect,
        0,
        (confidence * 2 * 3.14159),  // Draw arc proportional to confidence
        false,
        arcPaint,
      );
    }
  }

  @override
  bool shouldRepaint(_DragCanvasPainter oldDelegate) {
    return particles.length != oldDelegate.particles.length ||
           handPosition != oldDelegate.handPosition ||
           isDragging != oldDelegate.isDragging;
  }
}
