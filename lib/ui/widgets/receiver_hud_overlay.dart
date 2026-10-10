import 'dart:math' as math;
import 'package:flutter/material.dart';

// ─────────────────────────────────────────────────────────────────────────────
// ReceiverHUDOverlay — Module 5: Receiver Transfer Status HUD
// ─────────────────────────────────────────────────────────────────────────────
//
// Purpose:
//   Real-time visual feedback during receiver gesture matching and E2EE
//   decryption. Displays:
//     • Ultrasonic radar wave animation (peer discovery)
//     • Live distance meter (0-10m scale with color coding)
//     • Signal quality indicator (5-bar display)
//     • Transfer progress (% complete, ETA)
//     • Gesture state icon (✊🏻 → ✋🏻 → ✅)
//     • Status alerts (errors, timeouts, completed)
//
// Layout:
//   ┌─────────────────────────────┐
//   │ 📡 PEER DISCOVERY           │  ← Status bar
//   │                             │
//   │      🎯 RADAR WAVE          │  ← Radar animation
//   │     ╱   ╲                  │
//   │    ╱ 3.4m╲                │  ← Distance meter
//   │   ╱       ╲               │
//   │  ═══════════  ████░░░░░   │  ← Signal quality bars
//   │                             │
//   │  🔄 Biometric Verification  │  ← Progress label
//   │  ▓▓▓▓▓░░░░░░ 42%  ETA 2s   │  ← Progress bar + ETA
//   │                             │
//   └─────────────────────────────┘
//
// Performance Target: 60 FPS radar animation, <100ms render time
// ─────────────────────────────────────────────────────────────────────────────

enum HUDStatus {
  /// Idle state — no activity
  idle,

  /// Listening for ultrasonic peer broadcast
  listening,

  /// Peer detected — acquiring distance
  peerDiscovered,

  /// Receiver performing close→open gesture
  gestureCapture,

  /// Biometric matching in progress
  biometricMatching,

  /// File download in progress
  downloading,

  /// Decrypting file with AES-256-GCM
  decrypting,

  /// Transfer complete — success
  completed,

  /// Error occurred
  error,

  /// Timed out
  timedOut,
}

class ReceiverHUDOverlay extends StatefulWidget {
  /// Current HUD status
  final HUDStatus status;

  /// Distance to peer (meters), null if not yet acquired
  final double? distanceM;

  /// Signal quality (0.0 to 1.0)
  final double signalQuality;

  /// Transfer progress (0.0 to 1.0)
  final double progress;

  /// Current phase label (e.g., "Biometric Verification")
  final String phaseLabel;

  /// Estimated time remaining (seconds), null if unknown
  final int? etaSeconds;

  /// Error message, null if no error
  final String? errorMessage;

  /// Callback when user wants to cancel transfer
  final VoidCallback? onCancel;

  /// Callback when user wants to retry after error
  final VoidCallback? onRetry;

  const ReceiverHUDOverlay({
    super.key,
    required this.status,
    this.distanceM,
    this.signalQuality = 0.0,
    this.progress = 0.0,
    this.phaseLabel = 'Connecting...',
    this.etaSeconds,
    this.errorMessage,
    this.onCancel,
    this.onRetry,
  });

  @override
  State<ReceiverHUDOverlay> createState() => _ReceiverHUDOverlayState();
}

class _ReceiverHUDOverlayState extends State<ReceiverHUDOverlay>
    with SingleTickerProviderStateMixin {
  late AnimationController _radarController;

  @override
  void initState() {
    super.initState();
    _radarController = AnimationController(
      duration: const Duration(milliseconds: 2000),
      vsync: this,
    )..repeat();
  }

  @override
  void dispose() {
    _radarController.dispose();
    super.dispose();
  }

  Color _getStatusColor() {
    switch (widget.status) {
      case HUDStatus.idle:
        return Colors.grey;
      case HUDStatus.listening:
        return Colors.blue;
      case HUDStatus.peerDiscovered:
        return Colors.cyan;
      case HUDStatus.gestureCapture:
        return Colors.amber;
      case HUDStatus.biometricMatching:
        return Colors.purple;
      case HUDStatus.downloading:
        return Colors.indigo;
      case HUDStatus.decrypting:
        return Colors.teal;
      case HUDStatus.completed:
        return Colors.green;
      case HUDStatus.error:
        return Colors.red;
      case HUDStatus.timedOut:
        return Colors.orange;
    }
  }

  String _getStatusEmoji() {
    switch (widget.status) {
      case HUDStatus.idle:
        return '⏸️';
      case HUDStatus.listening:
        return '🎙️';
      case HUDStatus.peerDiscovered:
        return '📡';
      case HUDStatus.gestureCapture:
        return '✊🏻';
      case HUDStatus.biometricMatching:
        return '🔑';
      case HUDStatus.downloading:
        return '📥';
      case HUDStatus.decrypting:
        return '🔐';
      case HUDStatus.completed:
        return '✅';
      case HUDStatus.error:
        return '❌';
      case HUDStatus.timedOut:
        return '⏱️';
    }
  }

  String _getDistanceLabel() {
    if (widget.distanceM == null) return '-- m';
    return '${widget.distanceM!.toStringAsFixed(1)} m';
  }

  Color _getDistanceColor() {
    if (widget.distanceM == null) return Colors.grey;
    if (widget.distanceM! > 8.0) return Colors.red;
    if (widget.distanceM! > 5.0) return Colors.orange;
    if (widget.distanceM! > 3.0) return Colors.yellow;
    return Colors.green;
  }

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: Colors.black87,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(
          color: _getStatusColor().withValues(alpha: 0.7),
          width: 1,
        ),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // ── STATUS BAR ─────────────────────────────────────────────────────
          Row(
            children: [
              Text(
                '${_getStatusEmoji()} ${widget.status.toString().split('.').last.toUpperCase()}',
                style: TextStyle(
                  color: _getStatusColor(),
                  fontWeight: FontWeight.bold,
                  fontSize: 13,
                  letterSpacing: 0.5,
                ),
              ),
              const Spacer(),
              if (widget.errorMessage != null)
                Tooltip(
                  message: widget.errorMessage!,
                  child: Text(
                    '⚠️',
                    style: TextStyle(
                      color: Colors.red[300],
                      fontSize: 14,
                    ),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 12),

          // ── RADAR WAVE ANIMATION ───────────────────────────────────────────
          if (widget.status == HUDStatus.listening ||
              widget.status == HUDStatus.peerDiscovered)
            Center(
              child: SizedBox(
                width: 80,
                height: 80,
                child: CustomPaint(
                  painter: RadarPainter(
                    animationValue: _radarController.value,
                    statusColor: _getStatusColor(),
                    isPeerDetected: widget.status == HUDStatus.peerDiscovered,
                  ),
                ),
              ),
            ),
          if (widget.status == HUDStatus.listening ||
              widget.status == HUDStatus.peerDiscovered)
            const SizedBox(height: 12),

          // ── DISTANCE METER ─────────────────────────────────────────────────
          if (widget.distanceM != null)
            Column(
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text(
                      '📏 Distance',
                      style: TextStyle(
                        color: Colors.white70,
                        fontSize: 12,
                      ),
                    ),
                    Text(
                      _getDistanceLabel(),
                      style: TextStyle(
                        color: _getDistanceColor(),
                        fontWeight: FontWeight.bold,
                        fontSize: 14,
                        fontFamily: 'monospace',
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 6),
                ClipRRect(
                  borderRadius: BorderRadius.circular(2),
                  child: LinearProgressIndicator(
                    value: math.max(0, 1 - (widget.distanceM! / 10.0)),
                    minHeight: 4,
                    backgroundColor: Colors.grey[800],
                    valueColor: AlwaysStoppedAnimation<Color>(
                      _getDistanceColor(),
                    ),
                  ),
                ),
                const SizedBox(height: 8),
              ],
            ),

          // ── SIGNAL QUALITY BARS ────────────────────────────────────────────
          if (widget.signalQuality > 0)
            Column(
              children: [
                Row(
                  children: List.generate(5, (i) {
                    final threshold = (i + 1) * 0.2;
                    final isActive = widget.signalQuality >= threshold;
                    return Expanded(
                      child: Container(
                        height: 6,
                        margin: EdgeInsets.symmetric(horizontal: i == 0 ? 0 : 2),
                        decoration: BoxDecoration(
                          color: isActive
                              ? Colors.cyan.withValues(alpha: 0.8)
                              : Colors.grey[800],
                          borderRadius: BorderRadius.circular(1),
                        ),
                      ),
                    );
                  }),
                ),
                const SizedBox(height: 8),
              ],
            ),

          // ── PHASE LABEL ────────────────────────────────────────────────────
          Text(
            widget.phaseLabel,
            style: TextStyle(
              color: Colors.white70,
              fontSize: 12,
              letterSpacing: 0.3,
            ),
          ),
          const SizedBox(height: 8),

          // ── PROGRESS BAR WITH ETA ──────────────────────────────────────────
          if (widget.progress > 0 && widget.progress < 1.0)
            Column(
              children: [
                ClipRRect(
                  borderRadius: BorderRadius.circular(2),
                  child: LinearProgressIndicator(
                    value: widget.progress,
                    minHeight: 6,
                    backgroundColor: Colors.grey[800],
                    valueColor: AlwaysStoppedAnimation<Color>(
                      _getStatusColor(),
                    ),
                  ),
                ),
                const SizedBox(height: 6),
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text(
                      '${(widget.progress * 100).toStringAsFixed(0)}%',
                      style: const TextStyle(
                        color: Colors.white70,
                        fontSize: 11,
                      ),
                    ),
                    if (widget.etaSeconds != null)
                      Text(
                        'ETA ${widget.etaSeconds}s',
                        style: TextStyle(
                          color: widget.etaSeconds! < 10
                              ? Colors.yellow[300]
                              : Colors.white70,
                          fontSize: 11,
                        ),
                      ),
                  ],
                ),
                const SizedBox(height: 8),
              ],
            ),

          // ── ERROR MESSAGE ──────────────────────────────────────────────────
          if (widget.errorMessage != null)
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: Colors.red[900]!.withValues(alpha: 0.3),
                borderRadius: BorderRadius.circular(4),
                border: Border.all(
                  color: Colors.red[700]!.withValues(alpha: 0.5),
                ),
              ),
              child: Text(
                widget.errorMessage!,
                style: TextStyle(
                  color: Colors.red[200],
                  fontSize: 11,
                  height: 1.3,
                ),
              ),
            ),

          // ── ACTION BUTTONS ─────────────────────────────────────────────────
          if (widget.status == HUDStatus.error ||
              widget.status == HUDStatus.timedOut)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Row(
                children: [
                  if (widget.onRetry != null)
                    Expanded(
                      child: ElevatedButton(
                        onPressed: widget.onRetry,
                        style: ElevatedButton.styleFrom(
                          backgroundColor: Colors.green[700],
                          padding: const EdgeInsets.symmetric(vertical: 8),
                        ),
                        child: const Text(
                          '🔄 Retry',
                          style: TextStyle(fontSize: 12),
                        ),
                      ),
                    ),
                  if (widget.onRetry != null && widget.onCancel != null)
                    const SizedBox(width: 8),
                  if (widget.onCancel != null)
                    Expanded(
                      child: ElevatedButton(
                        onPressed: widget.onCancel,
                        style: ElevatedButton.styleFrom(
                          backgroundColor: Colors.red[700],
                          padding: const EdgeInsets.symmetric(vertical: 8),
                        ),
                        child: const Text(
                          '✕ Cancel',
                          style: TextStyle(fontSize: 12),
                        ),
                      ),
                    ),
                ],
              ),
            ),

          if (widget.status == HUDStatus.completed)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Container(
                padding: const EdgeInsets.all(8),
                decoration: BoxDecoration(
                  color: Colors.green[900]!.withValues(alpha: 0.3),
                  borderRadius: BorderRadius.circular(4),
                  border: Border.all(
                    color: Colors.green[700]!.withValues(alpha: 0.5),
                  ),
                ),
                child: const Row(
                  children: [
                    Text(
                      '✅ Transfer complete',
                      style: TextStyle(
                        color: Colors.green,
                        fontSize: 12,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// RadarPainter — Custom paint for ultrasonic radar wave animation
// ─────────────────────────────────────────────────────────────────────────────

class RadarPainter extends CustomPainter {
  final double animationValue;
  final Color statusColor;
  final bool isPeerDetected;

  RadarPainter({
    required this.animationValue,
    required this.statusColor,
    required this.isPeerDetected,
  });

  @override
  void paint(Canvas canvas, Size size) {
    final center = Offset(size.width / 2, size.height / 2);
    final baseRadius = size.width / 2 - 2;

    // ── Background circle ──
    canvas.drawCircle(
      center,
      baseRadius,
      Paint()
        ..color = Colors.white10
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1,
    );

    // ── Expanding wave rings ──
    final waveOpacity = (math.sin(animationValue * math.pi * 2) + 1) / 2;
    for (int i = 0; i < 3; i++) {
      final waveRadius = (animationValue * baseRadius +
              (i * baseRadius / 3))
          .toDouble();
      if (waveRadius < baseRadius) {
        canvas.drawCircle(
          center,
          waveRadius,
          Paint()
            ..color = statusColor.withValues(alpha: waveOpacity * 0.4)
            ..style = PaintingStyle.stroke
            ..strokeWidth = 1.5,
        );
      }
    }

    // ── Center dot ──
    canvas.drawCircle(
      center,
      3,
      Paint()
        ..color = statusColor
        ..style = PaintingStyle.fill,
    );

    // ── Peer indicator (if detected) ──
    if (isPeerDetected) {
      final angle = animationValue * math.pi * 2;
      final peerRadius = baseRadius * 0.6;
      final peerOffset = Offset(
        center.dx + peerRadius * math.cos(angle),
        center.dy + peerRadius * math.sin(angle),
      );
      canvas.drawCircle(
        peerOffset,
        4,
        Paint()
          ..color = Colors.cyan
          ..style = PaintingStyle.fill,
      );
    }

    // ── Sweep line ──
    canvas.drawLine(
      center,
      Offset(
        center.dx +
            baseRadius * math.cos(animationValue * math.pi * 2 - math.pi / 2),
        center.dy +
            baseRadius * math.sin(animationValue * math.pi * 2 - math.pi / 2),
      ),
      Paint()
        ..color = statusColor.withValues(alpha: 0.7)
        ..strokeWidth = 1.5,
    );
  }

  @override
  bool shouldRepaint(RadarPainter oldDelegate) =>
      animationValue != oldDelegate.animationValue ||
      statusColor != oldDelegate.statusColor ||
      isPeerDetected != oldDelegate.isPeerDetected;
}

// ─────────────────────────────────────────────────────────────────────────────
// EXAMPLE USAGE:
//
// ReceiverHUDOverlay(
//   status: HUDStatus.decrypting,
//   distanceM: 3.4,
//   signalQuality: 0.85,
//   progress: 0.62,
//   phaseLabel: '🔐 Decrypting file (AES-256-GCM)',
//   etaSeconds: 2,
//   onCancel: () => Navigator.pop(context),
// )
// ─────────────────────────────────────────────────────────────────────────────
