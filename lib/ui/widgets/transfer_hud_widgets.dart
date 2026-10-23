import 'dart:math';

import 'package:flutter/material.dart';

import '../theme/app_theme.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// Transfer HUD Widgets — shared data components for Sender / Receiver screens
/// Cyberpunk Glassmorphic design system (Electric Cyan / Neon Purple)
/// ─────────────────────────────────────────────────────────────────────────────

/// P2P peer connection status pill.
enum PeerLinkState { standby, pairing, connected, lost }

class PeerStatusChip extends StatelessWidget {
  final PeerLinkState state;
  final String detail;

  const PeerStatusChip({super.key, required this.state, this.detail = ''});

  @override
  Widget build(BuildContext context) {
    final (label, color) = switch (state) {
      PeerLinkState.standby => ('PEER: STANDBY', AppTheme.laserPurple),
      PeerLinkState.pairing => ('PEER: PAIRING…', AppTheme.cyberCyan),
      PeerLinkState.connected => ('PEER: CONNECTED', const Color(0xFF10B981)),
      PeerLinkState.lost => ('PEER: SIGNAL LOST', Colors.orangeAccent),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: Colors.black.withValues(alpha: 0.45),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: color.withValues(alpha: 0.55), width: 1.2),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 8,
            height: 8,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: color,
              boxShadow: [BoxShadow(color: color.withValues(alpha: 0.8), blurRadius: 8)],
            ),
          ),
          const SizedBox(width: 8),
          Text(
            detail.isEmpty ? label : '$label · $detail',
            style: TextStyle(
              color: color,
              fontSize: 11,
              fontWeight: FontWeight.bold,
              letterSpacing: 1.1,
              fontFamily: 'monospace',
            ),
          ),
        ],
      ),
    );
  }
}

/// Chunked transfer progress bar with throughput + chunk counters.
class TransferProgressBar extends StatelessWidget {
  final double progress; // 0..1
  final double speedMbps;
  final int chunksDone;
  final int chunksTotal;

  const TransferProgressBar({
    super.key,
    required this.progress,
    required this.speedMbps,
    required this.chunksDone,
    required this.chunksTotal,
  });

  @override
  Widget build(BuildContext context) {
    final pct = (progress.clamp(0.0, 1.0) * 100).toStringAsFixed(1);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text('TRANSFER PROGRESS',
                style: TextStyle(color: Colors.white70, fontSize: 10, letterSpacing: 1.4, fontWeight: FontWeight.bold)),
            Text('$pct%',
                style: const TextStyle(
                    color: AppTheme.cyberCyan, fontSize: 12, fontWeight: FontWeight.bold, fontFamily: 'monospace')),
          ],
        ),
        const SizedBox(height: 8),
        ClipRRect(
          borderRadius: BorderRadius.circular(6),
          child: LinearProgressIndicator(
            value: progress.clamp(0.0, 1.0),
            minHeight: 10,
            backgroundColor: Colors.white.withValues(alpha: 0.08),
            valueColor: AlwaysStoppedAnimation<Color>(
              progress >= 1.0 ? const Color(0xFF10B981) : AppTheme.cyberCyan,
            ),
          ),
        ),
        const SizedBox(height: 8),
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text('CHUNK $chunksDone/$chunksTotal',
                style: const TextStyle(color: Colors.white54, fontSize: 10, fontFamily: 'monospace')),
            Text('${speedMbps.toStringAsFixed(1)} Mbps',
                style: const TextStyle(color: AppTheme.laserPurple, fontSize: 10, fontWeight: FontWeight.bold, fontFamily: 'monospace')),
          ],
        ),
      ],
    );
  }
}

/// Reed-Solomon forward-error-correction indicator (RS(223+k, 255) adaptive parity).
class ReedSolomonIndicator extends StatelessWidget {
  final int paritySize;
  final int dataSize;
  final double overheadPercent;
  final double lossRate;

  const ReedSolomonIndicator({
    super.key,
    required this.paritySize,
    required this.dataSize,
    required this.overheadPercent,
    this.lossRate = 0.0,
  });

  @override
  Widget build(BuildContext context) {
    final healthy = lossRate < 5.0;
    final statusColor = healthy ? const Color(0xFF10B981) : Colors.orangeAccent;
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: Colors.black.withValues(alpha: 0.4),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: AppTheme.cyberCyan.withValues(alpha: 0.3)),
      ),
      child: Row(
        children: [
          Icon(Icons.shield_outlined, color: statusColor, size: 20),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('REED-SOLOMON FEC · RS($dataSize, ${dataSize + paritySize})',
                    style: const TextStyle(color: Colors.white, fontSize: 10.5, fontWeight: FontWeight.bold, letterSpacing: 0.8)),
                const SizedBox(height: 2),
                Text('Parity $paritySize sym · ${overheadPercent.toStringAsFixed(2)}% overhead · Loss ${lossRate.toStringAsFixed(1)}%',
                    style: const TextStyle(color: Colors.white54, fontSize: 9.5, fontFamily: 'monospace')),
              ],
            ),
          ),
          Text(healthy ? 'NOMINAL' : 'SCALING',
              style: TextStyle(color: statusColor, fontSize: 9.5, fontWeight: FontWeight.bold, letterSpacing: 1)),
        ],
      ),
    );
  }
}

/// Animated ultrasonic FSK wave visualizer (represents 18.5–20 kHz chirp band).
class UltrasonicWaveVisualizer extends StatefulWidget {
  final bool active;
  final Color color;

  const UltrasonicWaveVisualizer({super.key, required this.active, this.color = AppTheme.cyberCyan});

  @override
  State<UltrasonicWaveVisualizer> createState() => _UltrasonicWaveVisualizerState();
}

class _UltrasonicWaveVisualizerState extends State<UltrasonicWaveVisualizer>
    with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl;

  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController(vsync: this, duration: const Duration(milliseconds: 1600));
    if (widget.active) _ctrl.repeat();
  }

  @override
  void didUpdateWidget(UltrasonicWaveVisualizer old) {
    super.didUpdateWidget(old);
    if (widget.active && !old.active) {
      _ctrl.repeat();
    } else if (!widget.active && old.active) {
      _ctrl.stop();
      _ctrl.reset();
    }
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Container(
      height: 64,
      decoration: BoxDecoration(
        color: Colors.black.withValues(alpha: 0.45),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: widget.color.withValues(alpha: widget.active ? 0.6 : 0.25)),
      ),
      child: AnimatedBuilder(
        animation: _ctrl,
        builder: (context, _) => CustomPaint(
          size: const Size(double.infinity, 64),
          painter: _WavePainter(
            phase: _ctrl.value * 2 * pi,
            active: widget.active,
            color: widget.color,
          ),
        ),
      ),
    );
  }
}

class _WavePainter extends CustomPainter {
  final double phase;
  final bool active;
  final Color color;

  _WavePainter({required this.phase, required this.active, required this.color});

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color.withValues(alpha: active ? 0.9 : 0.25)
      ..strokeWidth = 2.5
      ..strokeCap = StrokeCap.round;

    const bars = 36;
    final gap = size.width / bars;
    for (int i = 0; i < bars; i++) {
      final x = gap * i + gap / 2;
      // FSK-style envelope: two beat frequencies composited
      final envelope = active
          ? (0.25 + 0.75 * (0.5 + 0.5 * sin(phase * 1.7 + i * 0.45)) * (0.5 + 0.5 * sin(phase + i * 0.9)))
          : 0.06;
      final h = size.height * envelope * 0.8;
      canvas.drawLine(
        Offset(x, size.height / 2 - h / 2),
        Offset(x, size.height / 2 + h / 2),
        paint,
      );
    }

    // Center frequency guide line
    final guide = Paint()
      ..color = color.withValues(alpha: 0.18)
      ..strokeWidth = 1;
    canvas.drawLine(Offset(0, size.height / 2), Offset(size.width, size.height / 2), guide);
  }

  @override
  bool shouldRepaint(_WavePainter old) => old.phase != phase || old.active != active;
}
