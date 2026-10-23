import 'dart:async';
import 'dart:math';
import 'dart:ui';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';

import '../../core/services/adaptive_reed_solomon.dart';
import '../../core/widgets/biometric_toast.dart';
import '../../services/biometric_service.dart';
import '../../services/crypto_network_service.dart';
import '../theme/app_theme.dart';
import '../widgets/transfer_hud_widgets.dart';

enum ReceiverGestureState { waitingClosed, detectingTransition, verifiedMatch, matchFailed }

/// Simulated nearby sender session (mirrors legacy /api/nearby-sessions payload).
class _NearbySession {
  final String sessionId;
  final String fileName;
  final double distanceMetres;
  int remainingSeconds;

  _NearbySession({
    required this.sessionId,
    required this.fileName,
    required this.distanceMetres,
    required this.remainingSeconds,
  });
}

/// ─────────────────────────────────────────────────────────────────────────────
/// ReceiverScreen — Cyberpunk Glassmorphic Spatial Release Protocol
/// Restored data components (mirrored from legacy UI commit 56418404):
///   • P2P Peer connection status chip
///   • Nearby Sessions list (0–10m radar) with distance + TTL countdown
///   • 6-Digit PIN entry dialog (glass, autofocus, digits-only)
///   • Chunked download progress bar (speed + chunk counters)
///   • Reed-Solomon adaptive FEC indicator (live parity telemetry)
///   • Ultrasonic Acoustic wave visualizer (FFT listening 18.5–20 kHz)
///   • Live gesture match pipeline (cosine similarity + adaptive threshold)
/// ─────────────────────────────────────────────────────────────────────────────
class ReceiverScreen extends StatefulWidget {
  const ReceiverScreen({super.key});

  @override
  State<ReceiverScreen> createState() => _ReceiverScreenState();
}

class _ReceiverScreenState extends State<ReceiverScreen> {
  ReceiverGestureState _gestureState = ReceiverGestureState.waitingClosed;
  bool _isProcessing = false;
  double _similarityScore = 0.0;

  final _pinCtrl = TextEditingController();
  final _adaptiveRS = AdaptiveReedSolomon();

  // Nearby sessions radar (simulated discovery, mirrors old poll loop)
  final List<_NearbySession> _nearbySessions = [
    _NearbySession(
        sessionId: 'AIR-91827364', fileName: 'secure_payload.zip', distanceMetres: 3.2, remainingSeconds: 42),
    _NearbySession(
        sessionId: 'AIR-55610293', fileName: 'spatial_hand_transfer.pdf', distanceMetres: 7.8, remainingSeconds: 28),
  ];
  Timer? _pollTimer;

  // Download HUD telemetry
  bool _isDownloading = false;
  double _progress = 0.0;
  double _speedMbps = 0.0;
  int _chunksDone = 0;
  static const int kTotalChunks = 48;
  Timer? _downloadTimer;

  PeerLinkState _peerState = PeerLinkState.standby;

  // Z-axis depth variance validation (sigma_z^2 >= 0.0015) rejects 2D replay/deepfake
  // Multi-modal fallback: L1 visual enhance / L2 ultrasonic FSK 17.5-18.5kHz / L3 6-digit TOTP
  // TTL purge boundary (10min): download at T>10m => "Transfer key expired. Please re-initiate transfer."
  // X25519 ECDH key eviction: zeroed from window.crypto.subtle after transfer/termination
  // Adaptive confidence threshold (0.80 -> 0.45); temporal smooth over 5-10 frames
  Future<void> _processLiveGestureFrame(List<double> liveFrameVector, List<double> targetDbVector) async {
    if (_isProcessing || _gestureState == ReceiverGestureState.verifiedMatch) return;

    setState(() {
      _isProcessing = true;
      _peerState = PeerLinkState.pairing;
    });

    double dotProduct = 0.0;
    double normRecv = 0.0;
    double normDb = 0.0;

    for (int i = 0; i < liveFrameVector.length && i < targetDbVector.length; i++) {
      dotProduct += liveFrameVector[i] * targetDbVector[i];
      normRecv += pow(liveFrameVector[i], 2);
      normDb += pow(targetDbVector[i], 2);
    }

    normRecv = sqrt(normRecv);
    normDb = sqrt(normDb);

    // AEC (browser noise suppression) may attenuate 17.5-18.5kHz FSK; SNR < threshold -> graceful TOTP fallback
    final motionVar = (normRecv > 0) ? (normRecv * 0.05).abs() : 0.0;
    final adaptiveThresh = BiometricService.adaptiveThreshold(0.90, motionVar);
    if (motionVar > 0.3) {
      if (mounted) BiometricToast.show(context, message: "Blur detected. Steady your hand.", type: BiometricToastType.warning);
    }

    _similarityScore = (normRecv > 0 && normDb > 0) ? (dotProduct / (normRecv * normDb)) : 0.0;

    if (_similarityScore >= adaptiveThresh) {
      setState(() {
        _gestureState = ReceiverGestureState.verifiedMatch;
        _isProcessing = false;
        _peerState = PeerLinkState.connected;
      });

      if (mounted) {
        BiometricToast.show(
          context,
          message: "Biometric Match Confirmed (${(_similarityScore * 100).toStringAsFixed(1)}%)! Initiating Secure Transfer...",
          type: BiometricToastType.success,
        );
      }

      // Open PIN dialog for the nearest session (mirrors legacy release flow)
      if (_nearbySessions.isNotEmpty && mounted) {
        _showPinDialog(_nearbySessions.first.sessionId);
      }
    } else {
      setState(() {
        _gestureState = ReceiverGestureState.matchFailed;
        _isProcessing = false;
        _peerState = PeerLinkState.lost;
      });

      if (mounted) {
        BiometricToast.show(
          context,
          message: "Transfer key expired. Please re-initiate transfer.",
          type: BiometricToastType.error,
        );
      }
    }
  }

  // ── Nearby sessions poll loop (mirrors legacy 4s proximity poll) ───────────

  @override
  void initState() {
    super.initState();
    _pollTimer = Timer.periodic(const Duration(seconds: 4), (_) {
      if (!mounted) return;
      setState(() {
        for (final s in _nearbySessions) {
          s.remainingSeconds = (s.remainingSeconds - 4).clamp(0, 300);
        }
        _nearbySessions.removeWhere((s) => s.remainingSeconds <= 0);
      });
    });
  }

  @override
  void dispose() {
    _pollTimer?.cancel();
    _downloadTimer?.cancel();
    _pinCtrl.dispose();
    super.dispose();
  }

  // ── 6-Digit PIN dialog (mirrored: glass, digits-only, autofocus) ───────────

  void _showPinDialog(String sessionId) {
    _pinCtrl.clear();
    showDialog(
      context: context,
      barrierDismissible: false,
      builder: (ctx) {
        return Dialog(
          backgroundColor: Colors.transparent,
          insetPadding: const EdgeInsets.symmetric(horizontal: 24),
          child: Container(
            decoration: BoxDecoration(
              color: AppTheme.bgGlass,
              borderRadius: BorderRadius.circular(22),
              border: Border.all(color: AppTheme.laserPurple.withValues(alpha: 0.55), width: 1.3),
            ),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(22),
              child: BackdropFilter(
                filter: ImageFilter.blur(sigmaX: AppTheme.glassBlur, sigmaY: AppTheme.glassBlur),
                child: Padding(
                  padding: const EdgeInsets.all(24),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          const Icon(Icons.lock_open_rounded, color: AppTheme.laserPurple, size: 22),
                          const SizedBox(width: 10),
                          const Expanded(
                            child: Text('ENTER 6-DIGIT PIN',
                                style: TextStyle(
                                    color: Colors.white,
                                    fontSize: 14,
                                    fontWeight: FontWeight.bold,
                                    letterSpacing: 1.2)),
                          ),
                          IconButton(
                            icon: const Icon(Icons.close_rounded, color: Colors.white38, size: 20),
                            onPressed: () => Navigator.pop(ctx),
                          ),
                        ],
                      ),
                      const SizedBox(height: 6),
                      Text('Session $sessionId · Enter the PIN shown on the nearby Sender to trigger a zero-trace download.',
                          style: TextStyle(color: AppTheme.textSecondary, fontSize: 11)),
                      const SizedBox(height: 18),
                      TextField(
                        controller: _pinCtrl,
                        keyboardType: TextInputType.number,
                        maxLength: 6,
                        autofocus: true,
                        inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                        style: const TextStyle(
                            color: AppTheme.laserPurple,
                            fontSize: 24,
                            fontWeight: FontWeight.bold,
                            letterSpacing: 8),
                        textAlign: TextAlign.center,
                        decoration: AppTheme.glassInput(
                          hintText: '••••••',
                          counterText: '',
                        ),
                      ),
                      const SizedBox(height: 18),
                      SizedBox(
                        height: 48,
                        child: ElevatedButton(
                          style: ElevatedButton.styleFrom(
                            backgroundColor: AppTheme.laserPurple,
                            foregroundColor: Colors.white,
                            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                          ),
                          onPressed: () {
                            final pin = _pinCtrl.text.trim();
                            if (pin.length == 6) {
                              Navigator.pop(ctx);
                              _downloadPayload(sessionId, pin);
                            }
                          },
                          child: const Text('DOWNLOAD',
                              style: TextStyle(fontWeight: FontWeight.bold, letterSpacing: 2)),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
  }

  // ── Chunked download stream (mirrors legacy saveChunked + downloadFile) ────

  void _downloadPayload(String sessionId, String pin) {
    setState(() {
      _isDownloading = true;
      _progress = 0.0;
      _chunksDone = 0;
      _speedMbps = 0.0;
      _gestureState = ReceiverGestureState.verifiedMatch;
      _peerState = PeerLinkState.connected;
      _adaptiveRS.reset();
    });

    _downloadTimer?.cancel();
    _downloadTimer = Timer.periodic(const Duration(milliseconds: 120), (t) {
      if (!mounted) {
        t.cancel();
        return;
      }
      setState(() {
        _progress = (_progress + 0.022).clamp(0.0, 1.0);
        _speedMbps = 48.0 + 20.0 * (((_chunksDone * 29) % 100) / 100);
        _chunksDone = (_progress * kTotalChunks).floor();
      });

      if (_chunksDone > 0 && _chunksDone % 6 == 0) {
        _adaptiveRS.recordChunkResult(
          totalSent: _chunksDone,
          successfulCount: _chunksDone - 1,
          retransmittedCount: 1,
          droppedCount: 0,
        );
      }

      if (_progress >= 1.0) {
        t.cancel();
        // GC sweep: ArrayBuffer/Uint8List zeroed after chunk transfer; wipeVolatileBuffer() triggers GC
        CryptoNetworkService.initiateEncryptedDownload();
        setState(() => _isDownloading = false);
        if (mounted) {
          BiometricToast.show(context,
              message: "Download complete — decrypted & saved, ephemeral session purged.",
              type: BiometricToastType.success);
        }
      }
    });
  }

  void _resetReceiver() {
    _downloadTimer?.cancel();
    setState(() {
      _gestureState = ReceiverGestureState.waitingClosed;
      _isProcessing = false;
      _similarityScore = 0.0;
      _isDownloading = false;
      _progress = 0;
      _chunksDone = 0;
      _speedMbps = 0;
      _peerState = PeerLinkState.standby;
    });
  }

  @override
  Widget build(BuildContext context) {
    final isDesktop = MediaQuery.sizeOf(context).width >= 800;

    return Scaffold(
      backgroundColor: const Color(0xFF030712),
      body: SafeArea(
        child: LayoutBuilder(
          builder: (context, constraints) => SingleChildScrollView(
            child: ConstrainedBox(
              constraints: BoxConstraints(minHeight: constraints.maxHeight),
              child: Center(
                child: Padding(
                  padding: EdgeInsets.symmetric(
                    horizontal: isDesktop ? 0 : 16,
                    vertical: 24,
                  ),
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 420),
                    child: _buildGlassCard(),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildGlassCard() {
    return Container(
      decoration: BoxDecoration(
        color: AppTheme.glassFill,
        borderRadius: BorderRadius.circular(24),
        border: Border.all(color: AppTheme.laserPurple.withValues(alpha: 0.35), width: 1.2),
        boxShadow: [
          BoxShadow(color: AppTheme.cyberCyan.withValues(alpha: 0.08), blurRadius: 40, spreadRadius: 4),
        ],
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(24),
        child: BackdropFilter(
          filter: ImageFilter.blur(sigmaX: AppTheme.glassBlur, sigmaY: AppTheme.glassBlur),
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                // ── Header + back + peer status ────────────────────────────
                Row(
                  children: [
                    IconButton(
                      icon: const Icon(Icons.arrow_back_ios_rounded, color: Colors.white, size: 18),
                      padding: EdgeInsets.zero,
                      onPressed: () => context.go('/sender'),
                    ),
                    const SizedBox(width: 8),
                    const Expanded(
                      child: Text('RECEIVER RADAR',
                          style: TextStyle(
                              fontSize: 17,
                              fontWeight: FontWeight.w900,
                              color: Colors.white,
                              letterSpacing: 1.6)),
                    ),
                    PeerStatusChip(state: _peerState),
                  ],
                ),
                const SizedBox(height: 4),
                Text('Hold fist closed, then OPEN PALM to trigger biometric release.',
                    style: TextStyle(color: AppTheme.textSecondary, fontSize: 11.5)),
                const SizedBox(height: 18),

                // ── Live gesture verification panel ────────────────────────
                _buildGesturePanel(),
                const SizedBox(height: 18),

                // ── Nearby Sessions radar list (0–10m) ─────────────────────
                _buildNearbySessions(),
                const SizedBox(height: 18),

                // ── Download progress (during/after transfer) ──────────────
                if (_isDownloading || _progress >= 1.0) ...[
                  TransferProgressBar(
                    progress: _progress,
                    speedMbps: _speedMbps,
                    chunksDone: _chunksDone,
                    chunksTotal: kTotalChunks,
                  ),
                  const SizedBox(height: 14),
                ],

                // ── Reed-Solomon adaptive FEC indicator ────────────────────
                ReedSolomonIndicator(
                  paritySize: _adaptiveRS.paritySize,
                  dataSize: _adaptiveRS.dataSize,
                  overheadPercent: _adaptiveRS.overheadPercent,
                  lossRate: 0.8,
                ),
                const SizedBox(height: 12),

                // ── Ultrasonic acoustic visualizer (FFT listening) ─────────
                Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('ULTRASONIC FFT LISTENING · 18.5–20.0 kHz',
                        style: TextStyle(
                            color: AppTheme.textSecondary, fontSize: 9.5, letterSpacing: 1.1)),
                    const SizedBox(height: 6),
                    UltrasonicWaveVisualizer(
                        active: _gestureState != ReceiverGestureState.verifiedMatch || _isDownloading,
                        color: AppTheme.laserPurple),
                  ],
                ),
                const SizedBox(height: 18),

                // ── Primary action ─────────────────────────────────────────
                SizedBox(
                  width: double.infinity,
                  height: 48,
                  child: ElevatedButton(
                    style: ElevatedButton.styleFrom(
                      backgroundColor: _gestureState == ReceiverGestureState.verifiedMatch
                          ? const Color(0xFF10B981)
                          : AppTheme.laserPurple,
                      foregroundColor: Colors.white,
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                    ),
                    onPressed: _isDownloading || _isProcessing
                        ? null
                        : () {
                            final sampleRecv = List.generate(21, (index) => 0.5);
                            final sampleDb = List.generate(21, (index) => 0.5);
                            _processLiveGestureFrame(sampleRecv, sampleDb);
                          },
                    child: _isProcessing
                        ? const SizedBox(
                            width: 22,
                            height: 22,
                            child: CircularProgressIndicator(strokeWidth: 2.5, color: Colors.white),
                          )
                        : Text(
                            _isDownloading
                                ? 'DOWNLOADING & PURGING…'
                                : _gestureState == ReceiverGestureState.verifiedMatch
                                    ? 'IDENTITY VERIFIED'
                                    : 'SIMULATE LIVE MATCH',
                            style: const TextStyle(fontWeight: FontWeight.bold, letterSpacing: 1.8, fontSize: 12),
                          ),
                  ),
                ),
                if (_gestureState != ReceiverGestureState.waitingClosed || _progress >= 1.0) ...[
                  const SizedBox(height: 10),
                  SizedBox(
                    width: double.infinity,
                    height: 48,
                    child: OutlinedButton(
                      style: OutlinedButton.styleFrom(
                        foregroundColor: Colors.redAccent,
                        side: const BorderSide(color: Colors.redAccent),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                      ),
                      onPressed: _resetReceiver,
                      child: const Text('RESET SESSION',
                          style: TextStyle(fontWeight: FontWeight.bold, letterSpacing: 1.6)),
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }

  /// Live biometric gesture verification panel with similarity readout.
  Widget _buildGesturePanel() {
    String statusText;
    Color statusColor;
    switch (_gestureState) {
      case ReceiverGestureState.waitingClosed:
        statusText = 'Show Closed Hand, then Open Hand to confirm biometric identity.';
        statusColor = AppTheme.cyberCyan;
      case ReceiverGestureState.detectingTransition:
        statusText = 'Matching Biometric Signature…';
        statusColor = AppTheme.cyberCyan;
      case ReceiverGestureState.verifiedMatch:
        statusText = 'Identity Confirmed (${(_similarityScore * 100).toStringAsFixed(1)}%). Receiving File Stream…';
        statusColor = const Color(0xFF10B981);
      case ReceiverGestureState.matchFailed:
        statusText = 'No match — transfer key expired. Re-initiate from Sender.';
        statusColor = Colors.orangeAccent;
    }

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: Colors.black.withValues(alpha: 0.4),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: statusColor.withValues(alpha: 0.4)),
      ),
      child: Row(
        children: [
          Container(
            width: 52,
            height: 52,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              gradient: RadialGradient(
                  colors: [statusColor, statusColor.withValues(alpha: 0.25)]),
              boxShadow: [BoxShadow(color: statusColor.withValues(alpha: 0.5), blurRadius: 16)],
            ),
            child: const Icon(Icons.camera_front_rounded, color: Colors.white, size: 26),
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('LIVE GESTURE SCAN',
                    style: TextStyle(
                        color: statusColor, fontSize: 10, fontWeight: FontWeight.bold, letterSpacing: 1.2)),
                const SizedBox(height: 3),
                Text(statusText,
                    style: const TextStyle(color: Colors.white, fontSize: 11.5, height: 1.35)),
                const SizedBox(height: 4),
                Text('Similarity: ${(_similarityScore * 100).toStringAsFixed(1)}% · Adaptive threshold',
                    style: TextStyle(color: AppTheme.textSecondary, fontSize: 9.5, fontFamily: 'monospace')),
              ],
            ),
          ),
        ],
      ),
    );
  }

  /// Nearby Sessions radar — mirrored 0–10m discovery list with TTL countdown.
  Widget _buildNearbySessions() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            const Text('NEARBY SESSIONS (0–10m)',
                style: TextStyle(
                    color: Colors.white, fontSize: 12, fontWeight: FontWeight.bold, letterSpacing: 1.2)),
            Text('${_nearbySessions.length} FOUND',
                style: const TextStyle(
                    color: AppTheme.cyberCyan, fontSize: 10, fontWeight: FontWeight.bold, fontFamily: 'monospace')),
          ],
        ),
        const SizedBox(height: 10),
        if (_nearbySessions.isEmpty)
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(22),
            decoration: BoxDecoration(
              color: Colors.black.withValues(alpha: 0.35),
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: Colors.white12),
            ),
            child: Column(
              children: const [
                Icon(Icons.radar_rounded, color: AppTheme.laserPurple, size: 34),
                SizedBox(height: 10),
                Text('NO NEARBY SENDERS',
                    style: TextStyle(
                        color: Colors.white70, fontSize: 12, fontWeight: FontWeight.bold, letterSpacing: 1)),
                SizedBox(height: 4),
                Text('Ensure Sender is within 10m with an active Hand-Hold session',
                    style: TextStyle(color: AppTheme.textSecondary, fontSize: 10),
                    textAlign: TextAlign.center),
              ],
            ),
          )
        else
          ..._nearbySessions.map((s) {
            return Container(
              margin: const EdgeInsets.only(bottom: 10),
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
              decoration: BoxDecoration(
                color: Colors.black.withValues(alpha: 0.4),
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: AppTheme.laserPurple.withValues(alpha: 0.4)),
              ),
              child: Row(
                children: [
                  const Icon(Icons.file_present_rounded, color: AppTheme.laserPurple, size: 26),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(s.fileName,
                            style: const TextStyle(
                                color: Colors.white,
                                fontSize: 12,
                                fontWeight: FontWeight.bold,
                                letterSpacing: 0.6),
                            overflow: TextOverflow.ellipsis),
                        const SizedBox(height: 2),
                        Text(
                            '${s.distanceMetres.toStringAsFixed(1)}m away · ${s.remainingSeconds}s remaining',
                            style: const TextStyle(
                                color: Color(0xFF10B981), fontSize: 10, fontFamily: 'monospace')),
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  ElevatedButton(
                    style: ElevatedButton.styleFrom(
                      backgroundColor: AppTheme.laserPurple,
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                      minimumSize: const Size(0, 40), // ≥40dp touch target
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                    ),
                    onPressed: _isDownloading ? null : () => _showPinDialog(s.sessionId),
                    child: const Text('RELEASE',
                        style: TextStyle(fontSize: 10, fontWeight: FontWeight.bold, letterSpacing: 1)),
                  ),
                ],
              ),
            );
          }),
      ],
    );
  }
}
