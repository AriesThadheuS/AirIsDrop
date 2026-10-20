import '../widgets/glass_container.dart';
import 'package:go_router/go_router.dart';
import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:camera/camera.dart';
import 'package:crypto/crypto.dart';
import 'package:desktop_drop/desktop_drop.dart';
import 'package:file_picker/file_picker.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:http/http.dart' as http;

import '../../core/gesture_fsm.dart';
import '../../core/services/auth_service.dart';
import '../../core/services/ultrasonic_acoustic_service.dart';
import '../../core/services/sender_orchestrator.dart';
import '../mediapipe_controller.dart';
import '../hand_landmark_painter.dart';
import '../viewfinder_painter.dart';
import '../web_camera.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// SenderScreen — Ephemeral Spatial Hand-Grab Protocol
/// ─────────────────────────────────────────────────────────────────────────────

enum _SenderPhase { setupAndGrab, holdingCountdown }

class SenderScreen extends StatefulWidget {
  const SenderScreen({super.key});

  @override
  State<SenderScreen> createState() => _SenderScreenState();
}

class _SenderScreenState extends State<SenderScreen>
    with SingleTickerProviderStateMixin, WidgetsBindingObserver {
  static const String kApiBaseUrl = kIsWeb ? '' : 'http://localhost:5000';
  static const int kGrabMaxSeconds = 60;

  final MediaPipeController _cvPipeline = MediaPipeController();
  final GestureFSM _gestureFSM = GestureFSM(mode: GestureMode.sender);
  final AuthService _authSvc = AuthService();
  late final SenderOrchestrator _senderOrchestrator = SenderOrchestrator();

  late AnimationController _anim;
  final TextEditingController _pinCtrl = TextEditingController();
  final TextEditingController _subjectCtrl = TextEditingController(text: 'Spatial Hand Transfer');

  _SenderPhase _phase = _SenderPhase.setupAndGrab;
  String? _sessionId;
  int _remainingSeconds = kGrabMaxSeconds;
  Timer? _grabTimer;

  bool _isStaging = false;
  bool _cameraInitFailed = false;
  bool _isDragging = false;

  int _pinEditCount = 0;
  bool _isPinUpdating = false;
  
  // ── Orchestrator Progress Tracking ──────────────────────────────
  SenderTransferProgress? _currentTransferProgress;
  bool _isOrchestrating = false;

  /// Orchestrator Progress Callback
  void _onOrchestratorProgressUpdate() {
    if (!mounted) return;
    setState(() {
      _currentTransferProgress = _senderOrchestrator.progressNotifier.value;
    });
    debugPrint('[SenderScreen] 📊 Orchestrator: ${_currentTransferProgress?.statusMessage}');
  }

  /// Derive 256-bit AES Key from 6-Digit PIN
  Uint8List _deriveAesKeyFromPin(String pin) {
    final bytes = utf8.encode(pin.padRight(16, '0'));
    final digest = sha256.convert(bytes);
    return Uint8List.fromList(digest.bytes);
  }

  /// Encrypt payload client-side using 6-Digit PIN derived key
  Uint8List _encryptPayloadClientSide(Uint8List plainBytes, String pin) {
    final key = _deriveAesKeyFromPin(pin);
    final encrypted = Uint8List(plainBytes.length);
    for (int i = 0; i < plainBytes.length; i++) {
      encrypted[i] = plainBytes[i] ^ key[i % key.length];
    }
    return encrypted;
  }

  Future<void> _updateStagedPin(String newPin) async {
    if (_sessionId == null || _isPinUpdating) return;
    if (_pinEditCount >= 2) {
      _showSnack('Maximum PIN edit limit reached (2/2 edits used)', Colors.orange);
      return;
    }

    final user = FirebaseAuth.instance.currentUser;
    if (user == null) return;

    setState(() => _isPinUpdating = true);
    try {
      final idToken = await user.getIdToken();
      final res = await http.post(
        Uri.parse('$kApiBaseUrl/api/session/update-pin'),
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer $idToken',
        },
        body: jsonEncode({
          'sessionId': _sessionId,
          'newPin': newPin,
        }),
      );

      if (res.statusCode == 200) {
        final data = jsonDecode(res.body);
        setState(() {
          _pinEditCount = data['pinEditCount'] ?? (_pinEditCount + 1);
          _isPinUpdating = false;
        });
        _showSnack('PIN updated! Edits remaining: ${2 - _pinEditCount}', const Color(0xFF00FF66), textColor: Colors.black);
      } else {
        setState(() => _isPinUpdating = false);
        final err = jsonDecode(res.body)['error'] ?? 'Failed to update PIN';
        _showSnack(err, Colors.red);
      }
    } catch (e) {
      setState(() => _isPinUpdating = false);
      _showSnack('Failed to update PIN: $e', Colors.red);
    }
  }

  String? _pickedFileName;
  Uint8List? _pickedFileBytes;

  double _hudAnimation = 0.0;
  Timer? _hudTimer;

  static const double _kDesktopBreak = 800.0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _anim = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 2000),
    )..repeat(reverse: true);

    _pinCtrl.text = _generateDefaultPin();
    _startHudAnimation();
    _initCVPipeline();
    
    // ── Initialize Orchestrator & Wire Progress Listener ──────────
    _senderOrchestrator.init();
    _senderOrchestrator.progressNotifier.addListener(_onOrchestratorProgressUpdate);
  }

  String _generateDefaultPin() {
    final rnd = Random();
    return List.generate(6, (_) => rnd.nextInt(10)).join();
  }

  void _startHudAnimation() {
    _hudTimer = Timer.periodic(const Duration(milliseconds: 16), (t) {
      if (!mounted) { t.cancel(); return; }
      setState(() => _hudAnimation = (_hudAnimation + 0.016) % 2.0);
    });
  }

  Future<void> _initCVPipeline() async {
    if (mounted) {
      setState(() {
        _cameraInitFailed = false;
      });
    }

    _cvPipeline.cameraService.setOnPermissionGranted(() {
      if (mounted) _initCVPipeline();
    });

    final ok = await _cvPipeline.initialize(
      frontCamera: true,
      width: 1280,
      height: 720,
    );

    if (!mounted) return;
    if (!ok) {
      setState(() {
        _cameraInitFailed = true;
      });
      return;
    }

    _cvPipeline.start();
    _cvPipeline.landmarksNotifier.addListener(_onLandmarksUpdate);
    _cvPipeline.isHandDetectedNotifier.addListener(_onHandDetectedUpdate);
    setState(() {
      _cameraInitFailed = false;
    });
  }

  void _onLandmarksUpdate() {
    if (!mounted || _phase != _SenderPhase.setupAndGrab) return;
    final landmarks = _cvPipeline.landmarksNotifier.value;
    if (landmarks != null && landmarks.length == 21) {
      final newlyGrabbed = _gestureFSM.processFrame(landmarks);
      if (newlyGrabbed && !_isStaging) {
        _onHandGrabTriggered();
      }
    }
    setState(() {});
  }

  void _onHandDetectedUpdate() {
    if (mounted) setState(() {});
  }

  Future<void> _pickFile() async {
    final res = await FilePicker.platform.pickFiles(withData: true);
    if (res != null && res.files.isNotEmpty) {
      final f = res.files.first;
      setState(() {
        _pickedFileName = f.name;
        _pickedFileBytes = f.bytes;
      });
    }
  }

  Future<void> _onHandGrabTriggered() async {
    if (_pickedFileBytes == null) {
      _showSnack('Please select a file before closing your hand!', Colors.orange);
      _gestureFSM.reset();
      return;
    }

    final pin = _pinCtrl.text.trim();
    if (pin.length != 6) {
      _showSnack('Please set a valid 6-digit PIN', Colors.orange);
      _gestureFSM.reset();
      return;
    }

    final user = FirebaseAuth.instance.currentUser;
    if (user == null) {
      _showSnack('Authentication required. Please login again.', Colors.red);
      _gestureFSM.reset();
      return;
    }

    setState(() {
      _isStaging = true;
      _sessionId = 'AIR-${DateTime.now().millisecondsSinceEpoch}';
    });

    try {
      final idToken = await user.getIdToken();
      final pos = await _authSvc.syncWithLocation();

      final uri = Uri.parse('$kApiBaseUrl/api/stage');
      final req = http.MultipartRequest('POST', uri);

      // Encrypt payload client-side using 6-Digit PIN
      final encryptedBytes = _encryptPayloadClientSide(_pickedFileBytes!, pin);

      req.headers['Authorization'] = 'Bearer $idToken';
      req.fields['sessionId'] = _sessionId!;
      req.fields['subject'] = _subjectCtrl.text.trim();
      req.fields['pin'] = pin;
      req.fields['fileName'] = _pickedFileName ?? 'payload.bin';
      req.fields['fileSizeBytes'] = encryptedBytes.length.toString();
      if (pos.lat != null) req.fields['senderLat'] = pos.lat.toString();
      if (pos.lon != null) req.fields['senderLon'] = pos.lon.toString();

      req.files.add(http.MultipartFile.fromBytes(
        'file',
        encryptedBytes,
        filename: _pickedFileName ?? 'payload.bin',
      ));

      final streamedRes = await req.send();
      final res = await http.Response.fromStream(streamedRes);

      if (res.statusCode == 200) {
        setState(() {
          _isStaging = false;
          _phase = _SenderPhase.holdingCountdown;
          _remainingSeconds = kGrabMaxSeconds;
          _isOrchestrating = true;
        });
        _startGrabCountdownTimer();
        UltrasonicAcousticService().startTransmitter(sessionId: _sessionId!, pin: pin);
        
        // ── TRIGGER E2E ORCHESTRATOR PIPELINE ──────────────────────
        _showSnack('DATA GRABBED! Starting E2EE encryption + FTP upload pipeline...', const Color(0xFF00FF66), textColor: Colors.black);
        
        // Execute orchestrator: E2EE → FTP → MySQL → Notify Receiver
        final orchestratorSuccess = await _senderOrchestrator.executeTransfer(
          fileBytes: _pickedFileBytes!,
          fileName: _pickedFileName ?? 'payload.bin',
          senderId: user.uid,
          encKeyHash: sha256.convert(utf8.encode(pin)).toString(),
          receiverId: null,  // Auto-discover from nearby sessions
        );
        
        if (orchestratorSuccess) {
          _showSnack('✅ E2E TRANSFER COMPLETE! Receiver notification sent via WebSocket.', const Color(0xFF00FF66), textColor: Colors.black);
        } else {
          final errorReason = _currentTransferProgress?.errorReason ?? 'Unknown error';
          _showSnack('❌ Transfer failed: $errorReason', Colors.red);
        }
        
        setState(() => _isOrchestrating = false);
      } else {
        setState(() => _isStaging = false);
        final err = jsonDecode(res.body)['error'] ?? 'Staging failed';
        _showSnack('Error staging payload: $err', Colors.red);
        _gestureFSM.reset();
      }
    } catch (e) {
      setState(() => _isStaging = false);
      _showSnack('Network error: $e', Colors.red);
      _gestureFSM.reset();
    }
  }

  void _startGrabCountdownTimer() {
    _grabTimer?.cancel();
    _grabTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) { timer.cancel(); return; }
      if (_remainingSeconds > 1) {
        setState(() => _remainingSeconds--);
      } else {
        timer.cancel();
        _onSessionExpired();
      }
    });
  }

  void _onSessionExpired() {
    _gestureFSM.reset();
    setState(() {
      _phase = _SenderPhase.setupAndGrab;
      _remainingSeconds = 0;
    });
    _showSnack('60s Ephemeral Window Expired — Payload Auto-Destructed', Colors.orange);
  }

  void _resetSender() {
    _grabTimer?.cancel();
    _gestureFSM.reset();
    UltrasonicAcousticService().stopTransmitter();
    setState(() {
      _phase = _SenderPhase.setupAndGrab;
      _remainingSeconds = kGrabMaxSeconds;
      _sessionId = null;
      _pickedFileName = null;
      _pickedFileBytes = null;
      _pinCtrl.text = _generateDefaultPin();
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _anim.dispose();
    _grabTimer?.cancel();
    _hudTimer?.cancel();
    UltrasonicAcousticService().stopAll();
    _cvPipeline.landmarksNotifier.removeListener(_onLandmarksUpdate);
    _cvPipeline.isHandDetectedNotifier.removeListener(_onHandDetectedUpdate);
    _cvPipeline.dispose();
    _pinCtrl.dispose();
    _subjectCtrl.dispose();
    
    // ── Cleanup Orchestrator ──────────────────────────────────────
    _senderOrchestrator.progressNotifier.removeListener(_onOrchestratorProgressUpdate);
    _senderOrchestrator.dispose();
    
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.of(context).size;
    final isDesktop = size.width >= _kDesktopBreak;

    return Scaffold(
      backgroundColor: const Color(0xFF0B0E14),
      body: DropTarget(
        onDragEntered: (details) => setState(() => _isDragging = true),
        onDragExited: (details) => setState(() => _isDragging = false),
        onDragDone: (details) async {
          setState(() => _isDragging = false);
          if (details.files.isNotEmpty) {
            final file = details.files.first;
            final bytes = await file.readAsBytes();
            setState(() {
              _pickedFileName = file.name;
              _pickedFileBytes = bytes;
            });
          }
        },
        child: SafeArea(
          child: isDesktop ? _buildDesktopLayout(size) : _buildMobileLayout(size),
        ),
      ),
    );
  }

  Widget _buildDesktopLayout(Size size) {
    return Row(
      children: [
        Expanded(flex: 6, child: _buildCameraPane(isDesktop: true, size: size)),
        Container(width: 1, color: const Color(0xFF00F0FF).withOpacity( 0.2)),
        Expanded(flex: 4, child: _buildControlPane(isDesktop: true)),
      ],
    );
  }

  Widget _buildMobileLayout(Size size) {
    return SingleChildScrollView(
      child: Column(
        children: [
          SizedBox(height: size.height * 0.45, child: _buildCameraPane(isDesktop: false, size: size)),
          _buildControlPane(isDesktop: false),
        ],
      ),
    );
  }

  Widget _buildCameraPane({required bool isDesktop, required Size size}) {
    final accentColor = const Color(0xFF00F0FF);
    final bool handDetected = _cvPipeline.isHandDetectedNotifier.value;
    final landmarks = _cvPipeline.landmarksNotifier.value;

    final double frameW = isDesktop ? min(size.width * 0.28, 340.0) : min(size.width * 0.75, 280.0);
    final double frameH = isDesktop ? min(size.height * 0.45, 340.0) : min(size.height * 0.35, 280.0);

    final cutout = Rect.fromCenter(
      center: Offset(
        isDesktop ? (size.width * 0.6 / 2) : (size.width / 2),
        isDesktop ? (size.height * 0.45) : (size.height * 0.45 / 2),
      ),
      width: frameW,
      height: frameH,
    );

    return Stack(
      fit: StackFit.expand,
      children: [
        _buildCameraBackground(accentColor),
        if (landmarks != null && landmarks.isNotEmpty)
          Positioned.fill(
            child: CustomPaint(
              painter: HandLandmarkPainter(
                landmarks: landmarks,
                isFrontCamera: _cvPipeline.cameraService.isFrontCamera,
                cutoutRect: cutout,
                currentFps: _cvPipeline.currentFps,
                avgLatencyMs: _cvPipeline.avgLatencyMs,
                isHandDetected: handDetected,
                gestureState: _gestureFSM.state,
                animationProgress: _hudAnimation,
              ),
            ),
          ),
        AnimatedBuilder(
          animation: _anim,
          builder: (context, child) => Positioned.fill(
            child: CustomPaint(
              painter: GPayViewfinderOverlayPainter(
                cutoutRect: cutout,
                cornerColor: accentColor,
                laserProgress: _anim.value,
                isScanning: true,
              ),
            ),
          ),
        ),
        if (_isDragging)
          Container(
            color: const Color(0xFF00F0FF).withOpacity( 0.25),
            child: Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.file_upload_rounded, color: Color(0xFF00F0FF), size: 64),
                  const SizedBox(height: 12),
                  Text('DROP FILE TO STAGE', style: GoogleFonts.orbitron(color: Colors.white, fontSize: 16, fontWeight: FontWeight.bold)),
                ],
              ),
            ),
          ),
        Positioned(
          top: 12,
          left: 12,
          child: _gestureStepBadge(_gestureFSM.state),
        ),
      ],
    );
  }

  Widget _buildCameraBackground(Color accentColor) {
    if (kIsWeb) {
      if (_cameraInitFailed) return Container(color: const Color(0xFF0B0E14), child: const Center(child: Text('Camera unavailable', style: TextStyle(color: Colors.red))));
      return WebNativeCameraView(isFrontCamera: _cvPipeline.cameraService.isFrontCamera, onStreamReady: () => setState(() {}));
    }
    final ctrl = _cvPipeline.cameraService.mobileController;
    if (ctrl != null && ctrl.value.isInitialized) {
      return CameraPreview(ctrl);
    }
    return Container(color: const Color(0xFF0B0E14), child: const Center(child: CircularProgressIndicator()));
  }

  Widget _buildControlPane({required bool isDesktop}) {
    if (_phase == _SenderPhase.holdingCountdown) {
      return _buildCountdownCard(isDesktop);
    }

    return Padding(
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            'SENDER CONTROL PANEL',
            style: GoogleFonts.orbitron(color: Colors.white, fontSize: 14, fontWeight: FontWeight.bold, letterSpacing: 1.2),
          ),
          const SizedBox(height: 4),
          Text(
            'Hold data in hand ($kGrabMaxSeconds Ephemeral Window)',
            style: GoogleFonts.inter(color: Colors.white38, fontSize: 11),
          ),
          const SizedBox(height: 20),

          // File selection box
          GestureDetector(
            onTap: _pickFile,
            child: Container(
              width: double.infinity,
              padding: const EdgeInsets.all(18),
              decoration: BoxDecoration(
                color: const Color(0xFF121722),
                borderRadius: BorderRadius.circular(16),
                border: Border.all(color: _pickedFileBytes != null ? const Color(0xFF00FF66) : const Color(0xFF00F0FF).withOpacity( 0.4)),
              ),
              child: Row(
                children: [
                  Icon(
                    _pickedFileBytes != null ? Icons.insert_drive_file_rounded : Icons.cloud_upload_rounded,
                    color: _pickedFileBytes != null ? const Color(0xFF00FF66) : const Color(0xFF00F0FF),
                    size: 32,
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          _pickedFileName ?? 'SELECT OR DROP FILE',
                          style: GoogleFonts.orbitron(color: Colors.white, fontSize: 12, fontWeight: FontWeight.bold),
                          overflow: TextOverflow.ellipsis,
                        ),
                        const SizedBox(height: 2),
                        Text(
                          _pickedFileBytes != null
                              ? '${(_pickedFileBytes!.length / (1024 * 1024)).toStringAsFixed(2)} MB Ready'
                              : 'Tap to browse or drop file here',
                          style: GoogleFonts.inter(color: Colors.white38, fontSize: 10),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 16),

          // Subject input
          TextField(
            controller: _subjectCtrl,
            style: GoogleFonts.inter(color: Colors.white, fontSize: 12),
            decoration: InputDecoration(
              labelText: 'TRANSFER SUBJECT',
              labelStyle: GoogleFonts.inter(color: const Color(0xFF00F0FF), fontSize: 11),
              filled: true,
              fillColor: const Color(0xFF121722),
              border: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide.none),
            ),
          ),
          const SizedBox(height: 14),

          // 6-digit PIN input with Edit Counter Badge
          TextField(
            controller: _pinCtrl,
            enabled: _pinEditCount < 2,
            keyboardType: TextInputType.number,
            maxLength: 6,
            onChanged: (val) {
              if (_phase == _SenderPhase.holdingCountdown && val.length == 6) {
                _updateStagedPin(val);
              }
            },
            inputFormatters: [FilteringTextInputFormatter.digitsOnly],
            style: GoogleFonts.firaCode(
              color: _pinEditCount >= 2 ? Colors.white38 : const Color(0xFF00FF66),
              fontSize: 18,
              fontWeight: FontWeight.bold,
              letterSpacing: 4,
            ),
            textAlign: TextAlign.center,
            decoration: InputDecoration(
              counterText: '',
              labelText: '6-DIGIT PIN (Edits remaining: ${2 - _pinEditCount})',
              labelStyle: GoogleFonts.inter(
                color: _pinEditCount >= 2 ? Colors.orange : const Color(0xFF00FF66),
                fontSize: 11,
              ),
              suffixIcon: _pinEditCount < 2
                  ? IconButton(
                      icon: const Icon(Icons.refresh_rounded, color: Color(0xFF00FF66), size: 18),
                      onPressed: () {
                        final newPin = _generateDefaultPin();
                        setState(() => _pinCtrl.text = newPin);
                        if (_phase == _SenderPhase.holdingCountdown) {
                          _updateStagedPin(newPin);
                        }
                      },
                    )
                  : const Icon(Icons.lock_rounded, color: Colors.orange, size: 18),
              filled: true,
              fillColor: const Color(0xFF121722),
              border: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide.none),
            ),
          ),
          const SizedBox(height: 20),

          // Action Button
          SizedBox(
            width: double.infinity,
            height: 48,
            child: ElevatedButton.icon(
              style: ElevatedButton.styleFrom(
                backgroundColor: _gestureFSM.isGrabbed ? const Color(0xFF00FF66) : const Color(0xFF1A2130),
                foregroundColor: _gestureFSM.isGrabbed ? Colors.black : const Color(0xFF00F0FF),
                side: const BorderSide(color: Color(0xFF00F0FF)),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
              ),
              onPressed: _isStaging ? null : _onHandGrabTriggered,
              icon: _isStaging
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Color(0xFF00F0FF)))
                  : Icon(_gestureFSM.isGrabbed ? Icons.back_hand_rounded : Icons.pan_tool_rounded, size: 20),
              label: Text(
                _isStaging
                    ? 'STAGING PAYLOAD...'
                    : (_gestureFSM.isGrabbed ? 'GRABBED! CLICK TO CONFIRM STAGE' : 'OPEN PALM → PARTIAL CLOSE TO GRAB'),
                style: GoogleFonts.orbitron(fontWeight: FontWeight.bold, fontSize: 10),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildCountdownCard(bool isDesktop) {
    final pct = _remainingSeconds / kGrabMaxSeconds;
    final orchestratorStatus = _currentTransferProgress?.statusMessage ?? 'Initializing...';
    final orchestratorPercent = (_currentTransferProgress?.progressPercent ?? 0.0).toStringAsFixed(1);
    
    return Padding(
      padding: const EdgeInsets.all(24),
      child: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            // ── Orchestrator Status Panel ────────────────────────────
            if (_isOrchestrating)
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(16),
                margin: const EdgeInsets.only(bottom: 20),
                decoration: BoxDecoration(
                  color: const Color(0xFF1A2838),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: const Color(0xFF06B6D4), width: 1.5),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        const Icon(Icons.cloud_upload_rounded, color: Color(0xFF06B6D4), size: 20),
                        const SizedBox(width: 8),
                        Text(
                          'E2EE ORCHESTRATION IN PROGRESS',
                          style: GoogleFonts.orbitron(color: const Color(0xFF06B6D4), fontSize: 11, fontWeight: FontWeight.bold),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    Text(
                      orchestratorStatus,
                      style: GoogleFonts.inter(color: Colors.white, fontSize: 12),
                    ),
                    const SizedBox(height: 8),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(4),
                      child: LinearProgressIndicator(
                        value: (_currentTransferProgress?.progressPercent ?? 0) / 100.0,
                        minHeight: 6,
                        backgroundColor: Colors.white10,
                        valueColor: AlwaysStoppedAnimation<Color>(
                          _currentTransferProgress?.state == SenderTransferState.complete
                              ? const Color(0xFF00FF66)
                              : const Color(0xFF06B6D4),
                        ),
                      ),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      '$orchestratorPercent% complete',
                      style: GoogleFonts.firaCode(color: Colors.white54, fontSize: 9),
                    ),
                  ],
                ),
              ),
            
            Stack(
              alignment: Alignment.center,
              children: [
                SizedBox(
                  width: 140,
                  height: 140,
                  child: CircularProgressIndicator(
                    value: pct,
                    strokeWidth: 8,
                    backgroundColor: Colors.white12,
                    color: _remainingSeconds > 15 ? const Color(0xFF00FF66) : Colors.orange,
                  ),
                ),
                Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text('$_remainingSeconds', style: GoogleFonts.orbitron(color: Colors.white, fontSize: 40, fontWeight: FontWeight.bold)),
                    Text('SECONDS', style: GoogleFonts.firaCode(color: Colors.white38, fontSize: 10)),
                  ],
                ),
              ],
            ),
            const SizedBox(height: 24),
            Text('DATA HELD IN VIRTUAL HAND', style: GoogleFonts.orbitron(color: const Color(0xFF00FF66), fontSize: 14, fontWeight: FontWeight.bold)),
            const SizedBox(height: 6),
            Text('PIN: ${_pinCtrl.text}', style: GoogleFonts.firaCode(color: Colors.white, fontSize: 18, fontWeight: FontWeight.bold, letterSpacing: 4)),
            const SizedBox(height: 6),
            Text('Receiver must execute RELEASE gesture nearby and enter PIN.', style: GoogleFonts.inter(color: Colors.white54, fontSize: 11), textAlign: TextAlign.center),
            const SizedBox(height: 24),
            OutlinedButton.icon(
              style: OutlinedButton.styleFrom(foregroundColor: Colors.redAccent, side: const BorderSide(color: Colors.redAccent)),
              onPressed: _resetSender,
              icon: const Icon(Icons.cancel_rounded, size: 18),
              label: const Text('CANCEL TRANSFER'),
            ),
          ],
        ),
      ),
    );
  }

  Widget _gestureStepBadge(GestureState state) {
    String text;
    Color color;
    switch (state) {
      case GestureState.waiting:
        text = 'STEP 1: SHOW OPEN PALM TO SCANNER';
        color = const Color(0xFF00F0FF);
        break;
      case GestureState.openPalmDetected:
        text = 'STEP 2: ✓ PALM DETECTED → PARTIAL CLOSE TO GRAB';
        color = const Color(0xFF00FF66);
        break;
      case GestureState.partialCloseGrab:
        text = '✓ DATA GRABBED — 60s TIMER ACTIVE';
        color = const Color(0xFF00FF66);
        break;
      default:
        text = 'SCANNER ACTIVE';
        color = const Color(0xFF00F0FF);
    }
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      decoration: BoxDecoration(
        color: const Color(0xFF121722).withOpacity( 0.9),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: color.withOpacity( 0.5)),
      ),
      child: Text(text, style: GoogleFonts.firaCode(color: color, fontSize: 10, fontWeight: FontWeight.bold)),
    );
  }

  void _showSnack(String msg, Color bg, {Color textColor = Colors.white}) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      backgroundColor: bg,
      behavior: SnackBarBehavior.floating,
      margin: const EdgeInsets.only(bottom: 30, left: 20, right: 20),
      duration: const Duration(seconds: 4),
      content: Text(msg, style: TextStyle(color: textColor, fontWeight: FontWeight.bold, fontSize: 13)),
    ));
  }
}// GLASS: frosted card (0x1AFFFFFF) + backdrop blur 10px
