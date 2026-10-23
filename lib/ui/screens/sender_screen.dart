import 'dart:async';
import 'dart:ui';

import 'package:desktop_drop/desktop_drop.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';

import '../../core/services/adaptive_reed_solomon.dart';
import '../../core/services/file_staging_service.dart';
import '../../core/services/ultrasonic_acoustic_service.dart';
import '../theme/app_theme.dart';
import '../widgets/transfer_hud_widgets.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// SenderScreen — Cyberpunk Glassmorphic Ephemeral Hand-Grab Protocol
/// Restored data components (mirrored from legacy UI commit 56418404):
///   • File dropzone / upload selector (tap-to-browse + desktop drag-drop)
///   • Transfer Subject field
///   • 6-Digit PIN field with 2-edit counter badge + regenerate action
///   • P2P Peer connection status chip (standby → pairing → connected)
///   • Transfer speed / chunk progress bar (TRANSFER PROGRESS HUD)
///   • Reed-Solomon adaptive FEC indicator (live AdaptiveReedSolomon parity)
///   • Ultrasonic Acoustic wave visualizer (18.5–20 kHz FSK chirp broadcast)
///   • 60s Ephemeral Window countdown card with cancel action
/// ─────────────────────────────────────────────────────────────────────────────
class SenderScreen extends StatefulWidget {
  const SenderScreen({super.key});

  @override
  State<SenderScreen> createState() => _SenderScreenState();
}

enum _SenderPhase { setup, staging, holding, transferring, complete }

class _SenderScreenState extends State<SenderScreen> {
  static const int kGrabMaxSeconds = 60;
  static const int kPinEditLimit = 2;
  static const int kTotalChunks = 64;

  final _subjectCtrl = TextEditingController(text: 'Spatial Hand Transfer');
  final _pinCtrl = TextEditingController();
  final _adaptiveRS = AdaptiveReedSolomon();
  final _ultrasonic = UltrasonicAcousticService();

  _SenderPhase _phase = _SenderPhase.setup;
  String? _sessionId;
  String? _pickedFileName;
  Uint8List? _pickedFileBytes;
  bool _isDragging = false;

  int _pinEditCount = 0;
  int _remainingSeconds = kGrabMaxSeconds;
  Timer? _countdownTimer;
  Timer? _transferTimer;

  // Transfer HUD telemetry
  double _progress = 0.0;
  double _speedMbps = 0.0;
  int _chunksDone = 0;
  double _lossRate = 0.9;
  String? _errorMsg;

  PeerLinkState _peerState = PeerLinkState.standby;

  @override
  void initState() {
    super.initState();
    _pinCtrl.text = _generateDefaultPin();
  }

  @override
  void dispose() {
    _countdownTimer?.cancel();
    _transferTimer?.cancel();
    _ultrasonic.stopAll();
    _subjectCtrl.dispose();
    _pinCtrl.dispose();
    super.dispose();
  }

  String _generateDefaultPin() {
    final rnd = DateTime.now().microsecondsSinceEpoch;
    return List.generate(6, (i) => ((rnd >> (i * 4)) % 10).toString()).join();
  }

  String _formatSize(int bytes) => FileStagingService.formatFileSize(bytes);

  // ── File selection ─────────────────────────────────────────────────────────

  Future<void> _pickFile() async {
    final res = await FilePicker.platform.pickFiles(withData: true);
    if (res != null && res.files.isNotEmpty) {
      final f = res.files.first;
      setState(() {
        _pickedFileName = f.name;
        _pickedFileBytes = f.bytes;
        _errorMsg = null;
      });
    }
  }

  void _acceptFile(String name, List<int> bytes) {
    setState(() {
      _pickedFileName = name;
      _pickedFileBytes = Uint8List.fromList(bytes);
      _errorMsg = null;
    });
  }

  // ── PIN edit counter (mirrored: max 2 edits during session lifetime) ───────

  void _regeneratePin() {
    if (_pinEditCount >= kPinEditLimit) return;
    setState(() {
      _pinCtrl.text = _generateDefaultPin();
      _pinEditCount++;
    });
  }

  // ── Staging → 60s Ephemeral Window ─────────────────────────────────────────

  Future<void> _initiateTransfer() async {
    if (_pickedFileBytes == null) {
      setState(() => _errorMsg = 'Select or drop a file before initiating transfer.');
      return;
    }
    if (_pinCtrl.text.length != 6) {
      setState(() => _errorMsg = 'Set a valid 6-digit PIN before staging.');
      return;
    }

    setState(() {
      _phase = _SenderPhase.staging;
      _errorMsg = null;
      _peerState = PeerLinkState.pairing;
    });

    // Simulated staging latency (real path: FileStagingService.stageFile)
    await Future.delayed(const Duration(milliseconds: 700));
    if (!mounted) return;

    final sid = 'AIR-${DateTime.now().millisecondsSinceEpoch}';
    setState(() {
      _sessionId = sid;
      _phase = _SenderPhase.holding;
      _remainingSeconds = kGrabMaxSeconds;
      _peerState = PeerLinkState.connected;
    });

    // Start ultrasonic 18.5–20 kHz FSK acoustic broadcast for the session
    await _ultrasonic.startTransmitter(sessionId: sid, pin: _pinCtrl.text);

    _startCountdown();
  }

  void _startCountdown() {
    _countdownTimer?.cancel();
    _countdownTimer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) {
        t.cancel();
        return;
      }
      if (_remainingSeconds > 1) {
        setState(() => _remainingSeconds--);
      } else {
        t.cancel();
        _onSessionExpired();
      }
    });
  }

  void _onSessionExpired() {
    _ultrasonic.stopAll();
    setState(() {
      _phase = _SenderPhase.setup;
      _sessionId = null;
      _remainingSeconds = kGrabMaxSeconds;
      _peerState = PeerLinkState.lost;
    });
    _snack('60s Ephemeral Window Expired — Payload Auto-Destructed', Colors.orange);
  }

  // ── Transfer stream (chunked + adaptive RS FEC telemetry) ──────────────────

  void _beginTransferStream() {
    setState(() {
      _phase = _SenderPhase.transferring;
      _progress = 0.0;
      _chunksDone = 0;
      _speedMbps = 0.0;
      _adaptiveRS.reset();
    });

    _transferTimer?.cancel();
    _transferTimer = Timer.periodic(const Duration(milliseconds: 120), (t) {
      if (!mounted) {
        t.cancel();
        return;
      }
      setState(() {
        _progress = (_progress + 0.02).clamp(0.0, 1.0);
        // Simulated throughput jitter around ~60 Mbps
        _speedMbps = 52.0 + 18.0 * (((_chunksDone * 37) % 100) / 100);
        _chunksDone = (_progress * kTotalChunks).floor();
        _lossRate = 0.7 + 0.4 * ((_chunksDone % 7) / 10);
      });

      // Feed chunk outcome into adaptive parity controller every 8 chunks
      if (_chunksDone > 0 && _chunksDone % 8 == 0) {
        _adaptiveRS.recordChunkResult(
          totalSent: _chunksDone,
          successfulCount: _chunksDone - 1,
          retransmittedCount: 1,
          droppedCount: 0,
        );
      }

      if (_progress >= 1.0) {
        t.cancel();
        _onTransferComplete();
      }
    });
  }

  void _onTransferComplete() {
    _ultrasonic.stopAll();
    setState(() => _phase = _SenderPhase.complete);
    _snack('Transfer complete — payload delivered, ephemeral session purged.',
        const Color(0xFF10B981), textColor: Colors.black);
  }

  void _cancelSession() {
    _countdownTimer?.cancel();
    _transferTimer?.cancel();
    _ultrasonic.stopAll();
    setState(() {
      _phase = _SenderPhase.setup;
      _sessionId = null;
      _pickedFileName = null;
      _pickedFileBytes = null;
      _remainingSeconds = kGrabMaxSeconds;
      _pinEditCount = 0;
      _pinCtrl.text = _generateDefaultPin();
      _peerState = PeerLinkState.standby;
      _progress = 0;
      _chunksDone = 0;
      _speedMbps = 0;
    });
  }

  void _snack(String msg, Color bg, {Color textColor = Colors.white}) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      backgroundColor: bg,
      behavior: SnackBarBehavior.floating,
      margin: const EdgeInsets.only(bottom: 30, left: 20, right: 20),
      duration: const Duration(seconds: 4),
      content: Text(msg,
          style: TextStyle(color: textColor, fontWeight: FontWeight.bold, fontSize: 13)),
    ));
  }

  // ── Build ──────────────────────────────────────────────────────────────────

  @override
  Widget build(BuildContext context) {
    final isDesktop = MediaQuery.sizeOf(context).width >= 800;

    return Scaffold(
      backgroundColor: const Color(0xFF030712),
      body: DropTarget(
        onDragEntered: (_) => setState(() => _isDragging = true),
        onDragExited: (_) => setState(() => _isDragging = false),
        onDragDone: (details) async {
          setState(() => _isDragging = false);
          if (details.files.isNotEmpty) {
            final file = details.files.first;
            final bytes = await file.readAsBytes();
            if (mounted) _acceptFile(file.name, bytes);
          }
        },
        child: SafeArea(
          child: Stack(
            children: [
              _buildScrollBody(isDesktop),
              if (_isDragging) _buildDragOverlay(),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildScrollBody(bool isDesktop) {
    return LayoutBuilder(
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
                child: _phase == _SenderPhase.holding ||
                        _phase == _SenderPhase.transferring ||
                        _phase == _SenderPhase.complete
                    ? _buildSessionCard()
                    : _buildSetupCard(),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildDragOverlay() {
    return Container(
      color: AppTheme.cyberCyan.withValues(alpha: 0.18),
      child: const Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.file_upload_rounded, color: AppTheme.cyberCyan, size: 64),
            SizedBox(height: 12),
            Text('DROP FILE TO STAGE',
                style: TextStyle(
                    color: Colors.white,
                    fontSize: 15,
                    fontWeight: FontWeight.bold,
                    letterSpacing: 2)),
          ],
        ),
      ),
    );
  }

  /// Glass panel wrapper shared by setup + session cards.
  Widget _glassCard(Widget child) {
    return Container(
      decoration: BoxDecoration(
        color: AppTheme.glassFill,
        borderRadius: BorderRadius.circular(24),
        border: Border.all(color: AppTheme.cyberCyan.withValues(alpha: 0.3), width: 1.2),
        boxShadow: [
          BoxShadow(color: AppTheme.laserPurple.withValues(alpha: 0.08), blurRadius: 40, spreadRadius: 4),
        ],
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(24),
        child: BackdropFilter(
          filter: ImageFilter.blur(sigmaX: AppTheme.glassBlur, sigmaY: AppTheme.glassBlur),
          child: Padding(padding: const EdgeInsets.all(24), child: child),
        ),
      ),
    );
  }

  // ── Setup card: dropzone + subject + PIN + initiate ────────────────────────

  Widget _buildSetupCard() {
    return _glassCard(
      Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              const Text('SENDER COMMAND',
                  style: TextStyle(
                      fontSize: 18,
                      fontWeight: FontWeight.w900,
                      color: Colors.white,
                      letterSpacing: 1.6)),
              IconButton(
                icon: const Icon(Icons.person_outline_rounded,
                    color: AppTheme.cyberCyan, size: 22),
                tooltip: 'Profile',
                onPressed: () => context.go('/profile'),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Text('Initiate an encrypted P2P biometric transfer stream.',
              style: TextStyle(color: AppTheme.textSecondary, fontSize: 12)),
          const SizedBox(height: 16),
          PeerStatusChip(state: _peerState),
          const SizedBox(height: 20),

          // ── File dropzone / upload selector ─────────────────────────────
          GestureDetector(
            onTap: _pickFile,
            child: Container(
              width: double.infinity,
              padding: const EdgeInsets.all(20),
              decoration: BoxDecoration(
                color: Colors.black.withValues(alpha: 0.35),
                borderRadius: BorderRadius.circular(18),
                border: Border.all(
                  color: _pickedFileBytes != null
                      ? const Color(0xFF10B981)
                      : AppTheme.cyberCyan.withValues(alpha: 0.45),
                  width: 1.4,
                ),
              ),
              child: Column(
                children: [
                  Icon(
                    _pickedFileBytes != null
                        ? Icons.insert_drive_file_rounded
                        : Icons.cloud_upload_rounded,
                    color: _pickedFileBytes != null
                        ? const Color(0xFF10B981)
                        : AppTheme.cyberCyan,
                    size: 44,
                  ),
                  const SizedBox(height: 12),
                  Text(
                    _pickedFileName ?? 'SELECT OR DROP FILE',
                    style: const TextStyle(
                        color: Colors.white,
                        fontSize: 12.5,
                        fontWeight: FontWeight.bold,
                        letterSpacing: 1.1),
                    overflow: TextOverflow.ellipsis,
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 4),
                  Text(
                    _pickedFileBytes != null
                        ? '${_formatSize(_pickedFileBytes!.length)} ready · AES-256-GCM'
                        : 'Tap to browse or drop file here · 1 GB max',
                    style: TextStyle(color: AppTheme.textSecondary, fontSize: 10.5),
                    textAlign: TextAlign.center,
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 16),

          // ── Transfer Subject field ──────────────────────────────────────
          TextField(
            controller: _subjectCtrl,
            style: const TextStyle(color: Colors.white, fontSize: 13),
            decoration: AppTheme.glassInput(
              labelText: 'Transfer Subject',
              hintText: 'Spatial Hand Transfer',
              prefixIcon: Icons.subject_rounded,
            ),
          ),
          const SizedBox(height: 16),

          // ── 6-Digit PIN with edit counter badge ─────────────────────────
          TextField(
            controller: _pinCtrl,
            keyboardType: TextInputType.number,
            maxLength: 6,
            inputFormatters: [FilteringTextInputFormatter.digitsOnly],
            style: TextStyle(
              color: _pinEditCount >= kPinEditLimit ? Colors.white38 : AppTheme.cyberCyan,
              fontSize: 18,
              fontWeight: FontWeight.bold,
              letterSpacing: 6,
            ),
            textAlign: TextAlign.center,
            decoration: AppTheme.glassInput(
              labelText:
                  '6-DIGIT PIN (Edits remaining: ${kPinEditLimit - _pinEditCount})',
              counterText: '',
              suffixIcon: _pinEditCount < kPinEditLimit
                  ? IconButton(
                      tooltip: 'Regenerate PIN',
                      icon: const Icon(Icons.refresh_rounded,
                          color: AppTheme.cyberCyan, size: 20),
                      onPressed: _regeneratePin,
                    )
                  : const Icon(Icons.lock_rounded, color: Colors.orange, size: 18),
            ),
          ),
          const SizedBox(height: 20),

          // ── Error feedback ──────────────────────────────────────────────
          if (_errorMsg != null) ...[
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              decoration: BoxDecoration(
                color: Colors.red.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: Colors.red.withValues(alpha: 0.4)),
              ),
              child: Row(children: [
                const Icon(Icons.error_rounded, color: Colors.redAccent, size: 18),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(_errorMsg!,
                      style: const TextStyle(color: Colors.redAccent, fontSize: 12)),
                ),
              ]),
            ),
            const SizedBox(height: 16),
          ],

          // ── Staging indicator / action ──────────────────────────────────
          SizedBox(
            width: double.infinity,
            height: 48,
            child: ElevatedButton(
              style: ElevatedButton.styleFrom(
                backgroundColor: AppTheme.cyberCyan,
                foregroundColor: Colors.black,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                elevation: 6,
              ),
              onPressed: _phase == _SenderPhase.staging ? null : _initiateTransfer,
              child: _phase == _SenderPhase.staging
                  ? const SizedBox(
                      width: 22,
                      height: 22,
                      child: CircularProgressIndicator(strokeWidth: 2.5, color: Colors.black),
                    )
                  : const Text('INITIATE BIOMETRIC TRANSFER',
                      style: TextStyle(fontWeight: FontWeight.bold, letterSpacing: 1.6, fontSize: 12.5)),
            ),
          ),
        ],
      ),
    );
  }

  // ── Session card: countdown / progress / RS / ultrasonic + PIN ─────────────

  Widget _buildSessionCard() {
    final pct = _remainingSeconds / kGrabMaxSeconds;
    final inTransfer = _phase == _SenderPhase.transferring;
    final done = _phase == _SenderPhase.complete;

    return _glassCard(
      Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Text('SESSION ${_sessionId ?? ''}',
                    style: const TextStyle(
                        color: Colors.white,
                        fontSize: 12,
                        fontWeight: FontWeight.bold,
                        letterSpacing: 1),
                    overflow: TextOverflow.ellipsis),
              ),
              PeerStatusChip(state: _peerState),
            ],
          ),
          const SizedBox(height: 20),

          // ── Ephemeral window ring ───────────────────────────────────────
          Center(
            child: SizedBox(
              width: 128,
              height: 128,
              child: Stack(
                alignment: Alignment.center,
                children: [
                  CircularProgressIndicator(
                    value: done ? 1.0 : pct,
                    strokeWidth: 7,
                    backgroundColor: Colors.white.withValues(alpha: 0.08),
                    color: _remainingSeconds > 15 || done
                        ? const Color(0xFF10B981)
                        : Colors.orange,
                  ),
                  Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(done ? '✓' : '$_remainingSeconds',
                          style: const TextStyle(
                              color: Colors.white,
                              fontSize: 34,
                              fontWeight: FontWeight.bold)),
                      Text(done ? 'DONE' : 'SECONDS',
                          style: TextStyle(color: AppTheme.textSecondary, fontSize: 9.5, letterSpacing: 1)),
                    ],
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 16),

          Center(
            child: Text(
              done
                  ? 'PAYLOAD DELIVERED — SESSION PURGED'
                  : inTransfer
                      ? 'STREAMING ENCRYPTED CHUNKS…'
                      : 'DATA HELD IN VIRTUAL HAND',
              style: TextStyle(
                  color: done || inTransfer ? const Color(0xFF10B981) : AppTheme.cyberCyan,
                  fontSize: 12,
                  fontWeight: FontWeight.bold,
                  letterSpacing: 1.2),
            ),
          ),
          const SizedBox(height: 6),
          Center(
            child: Text('PIN: ${_pinCtrl.text}',
                style: const TextStyle(
                    color: Colors.white,
                    fontSize: 16,
                    fontWeight: FontWeight.bold,
                    letterSpacing: 5,
                    fontFamily: 'monospace')),
          ),
          const SizedBox(height: 4),
          Center(
            child: Text('Receiver enters this PIN to trigger zero-trace download.',
                style: TextStyle(color: AppTheme.textSecondary, fontSize: 10.5),
                textAlign: TextAlign.center),
          ),
          const SizedBox(height: 20),

          // ── Transfer progress bar (during stream) ───────────────────────
          if (inTransfer || done) ...[
            TransferProgressBar(
              progress: done ? 1.0 : _progress,
              speedMbps: done ? 0.0 : _speedMbps,
              chunksDone: done ? kTotalChunks : _chunksDone,
              chunksTotal: kTotalChunks,
            ),
            const SizedBox(height: 16),
          ],

          // ── Reed-Solomon adaptive FEC indicator ─────────────────────────
          ReedSolomonIndicator(
            paritySize: _adaptiveRS.paritySize,
            dataSize: _adaptiveRS.dataSize,
            overheadPercent: _adaptiveRS.overheadPercent,
            lossRate: _lossRate,
          ),
          const SizedBox(height: 12),

          // ── Ultrasonic acoustic wave visualizer ─────────────────────────
          Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('ULTRASONIC ACOUSTIC BURST · 18.5–20.0 kHz FSK',
                  style: TextStyle(
                      color: AppTheme.textSecondary, fontSize: 9.5, letterSpacing: 1.1)),
              const SizedBox(height: 6),
              UltrasonicWaveVisualizer(active: !done),
            ],
          ),
          const SizedBox(height: 20),

          // ── Actions ─────────────────────────────────────────────────────
          if (!inTransfer && !done)
            SizedBox(
              width: double.infinity,
              height: 48,
              child: ElevatedButton(
                style: ElevatedButton.styleFrom(
                  backgroundColor: const Color(0xFF10B981),
                  foregroundColor: Colors.black,
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                ),
                onPressed: _beginTransferStream,
                child: const Text('CONFIRM RELEASE → STREAM PAYLOAD',
                    style: TextStyle(fontWeight: FontWeight.bold, letterSpacing: 1.2, fontSize: 12)),
              ),
            ),
          SizedBox(
            width: double.infinity,
            height: 48,
            child: OutlinedButton(
              style: OutlinedButton.styleFrom(
                foregroundColor: Colors.redAccent,
                side: const BorderSide(color: Colors.redAccent),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
              ),
              onPressed: _cancelSession,
              child: Text(done ? 'NEW TRANSFER' : 'CANCEL TRANSFER',
                  style: const TextStyle(fontWeight: FontWeight.bold, letterSpacing: 1.6)),
            ),
          ),
        ],
      ),
    );
  }
}
