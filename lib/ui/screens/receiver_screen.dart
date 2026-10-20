import '../widgets/glass_container.dart';
import 'package:go_router/go_router.dart';
﻿import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:camera/camera.dart';
import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;

import '../../core/file_downloader.dart';
import '../../core/gesture_fsm.dart';
import '../../core/services/auth_service.dart';
import '../../core/services/local_sql_service.dart';
import '../../core/services/ultrasonic_acoustic_service.dart';
import '../../core/services/receiver_orchestrator.dart';
import '../../core/services/session_signaling_service.dart';
import '../mediapipe_controller.dart';
import '../hand_landmark_painter.dart';
import '../viewfinder_painter.dart';
import '../web_camera.dart';

/// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
/// ReceiverScreen â€” Ephemeral Spatial Release Protocol + Haversine Proximity
/// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

class ReceiverScreen extends StatefulWidget {
  const ReceiverScreen({super.key});

  @override
  State<ReceiverScreen> createState() => _ReceiverScreenState();
}

class _ReceiverScreenState extends State<ReceiverScreen>
    with SingleTickerProviderStateMixin, WidgetsBindingObserver {
  static const String kApiBaseUrl = kIsWeb ? '' : 'http://localhost:5000';

  final MediaPipeController _cvPipeline = MediaPipeController();
  final GestureFSM _gestureFSM = GestureFSM(mode: GestureMode.receiver);
  final LocalSQLService _localSql = LocalSQLService();
  final AuthService _authSvc = AuthService();
  late final ReceiverOrchestrator _receiverOrchestrator = ReceiverOrchestrator();
  late final SessionSignalingService _signalingService = SessionSignalingService();

  late AnimationController _anim;
  final TextEditingController _pinCtrl = TextEditingController();

  List<dynamic> _nearbySessions = [];
  Timer? _pollTimer;
  bool _isPolling = false;

  bool _isDownloading = false;
  bool _cameraInitFailed = false;

  double _hudAnimation = 0.0;
  Timer? _hudTimer;

  static const double _kDesktopBreak = 800.0;
  
  // â”€â”€ Orchestrator Progress Tracking â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  ReceiverTransferProgress? _currentReceiveProgress;
  bool _isOrchestrating = false;
  bool _showAlert = false;
  String? _alertMessage;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _anim = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 2000),
    )..repeat(reverse: true);

    _localSql.initialize();
    _startHudAnimation();
    _initCVPipeline();
    _startProximityPolling();

    UltrasonicAcousticService().startReceiver(
      sessionId: 'nearby_session',
      lat: _authSvc.currentLat,
      lon: _authSvc.currentLon,
      onVerified: (verified, msg) {
        if (mounted && verified) {
          _showSnack(msg ?? 'Acoustic verified!', const Color(0xFF00FF66), textColor: Colors.black);
        }
      },
    );
    
    // â”€â”€ Initialize Orchestrator & WebSocket Signaling â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    _receiverOrchestrator.init();
    _receiverOrchestrator.progressNotifier.addListener(_onOrchestratorProgressUpdate);
    
    // Connect to WebSocket for real-time sender notifications
    final userId = _authSvc.currentUser?.uid ?? 'anonymous';
    _signalingService.connectWebSocket(userId);
    _signalingService.sessionUpdateNotifier.addListener(_onSessionUpdate);
  }

  void _startHudAnimation() {
    _hudTimer = Timer.periodic(const Duration(milliseconds: 16), (t) {
      if (!mounted) { t.cancel(); return; }
      setState(() => _hudAnimation = (_hudAnimation + 0.016) % 2.0);
    });
  }

  /// Orchestrator Progress Callback
  void _onOrchestratorProgressUpdate() {
    if (!mounted) return;
    setState(() {
      _currentReceiveProgress = _receiverOrchestrator.progressNotifier.value;
    });
    debugPrint('[ReceiverScreen] ðŸ“Š Orchestrator: ${_currentReceiveProgress?.statusMessage}');
  }

  /// WebSocket Session Update Handler (Real-time Notifications)
  void _onSessionUpdate() {
    final session = _signalingService.sessionUpdateNotifier.value;
    if (session != null && mounted) {
      setState(() {
        _showAlert = true;
        _alertMessage = 'New transfer available: ${session.fileName} (${(session.fileSize / 1024 / 1024).toStringAsFixed(2)} MB)';
      });
      _showSnack('ðŸ”” Sender notification: ${session.fileName} ready for download!', const Color(0xFF06B6D4));
      
      // Auto-show PIN dialog after 2 seconds
      Future.delayed(const Duration(seconds: 2), () {
        if (mounted && _showAlert) {
          _showPinDialog(session.sessionId);
        }
      });
    }
  }

  Future<void> _initCVPipeline() async {
    if (mounted) setState(() => _cameraInitFailed = false);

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
      setState(() => _cameraInitFailed = true);
      return;
    }

    _cvPipeline.start();
    _cvPipeline.landmarksNotifier.addListener(_onLandmarksUpdate);
    _cvPipeline.isHandDetectedNotifier.addListener(_onHandDetectedUpdate);
    setState(() => _cameraInitFailed = false);
  }

  void _onLandmarksUpdate() {
    if (!mounted) return;
    final landmarks = _cvPipeline.landmarksNotifier.value;
    if (landmarks != null && landmarks.length == 21) {
      final released = _gestureFSM.processFrame(landmarks);
      if (released && !_isDownloading) {
        _onReleaseGestureTriggered();
      }
    }
    setState(() {});
  }

  void _onHandDetectedUpdate() {
    if (mounted) setState(() {});
  }

  void _startProximityPolling() {
    _fetchNearbySessions();
    _pollTimer?.cancel();
    _pollTimer = Timer.periodic(const Duration(seconds: 4), (_) => _fetchNearbySessions());
  }

  Future<void> _fetchNearbySessions() async {
    if (_isPolling) return;
    _isPolling = true;

    try {
      final pos = await _authSvc.syncWithLocation();
      final lat = pos.lat ?? 0.0;
      final lon = pos.lon ?? 0.0;

      final uri = Uri.parse('$kApiBaseUrl/api/nearby-sessions?lat=$lat&lon=$lon');
      final res = await http.get(uri).timeout(const Duration(seconds: 5));

      if (res.statusCode == 200 && mounted) {
        final data = jsonDecode(res.body);
        setState(() {
          _nearbySessions = data['sessions'] ?? [];
        });
      }
    } catch (e) {
      debugPrint('[ReceiverScreen] Nearby sessions fetch error: $e');
    } finally {
      _isPolling = false;
    }
  }

  void _onReleaseGestureTriggered() {
    if (_nearbySessions.isEmpty) {
      _showSnack('No active Sender sessions within 0â€“10 meters!', Colors.orange);
      _gestureFSM.reset();
      return;
    }
    
    // â”€â”€ TRIGGER BIOMETRIC VERIFICATION VIA ORCHESTRATOR â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    final sessionId = _nearbySessions.first['sessionId'] as String;
    final landmarks = _cvPipeline.landmarksNotifier.value;
    
    if (landmarks == null || landmarks.isEmpty) {
      _showSnack('Hand landmarks not detected. Try again.', Colors.orange);
      _gestureFSM.reset();
      return;
    }
    
    _showSnack('ðŸ” Verifying hand biometric...', const Color(0xFF06B6D4));
    _showPinDialog(sessionId);
  }

  void _showPinDialog(String sessionId) {
    _pinCtrl.clear();
    showDialog(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => AlertDialog(
        backgroundColor: const Color(0xFF121722),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(20),
          side: const BorderSide(color: Color(0xFF06B6D4), width: 1.5),
        ),
        title: Row(
          children: [
            const Icon(Icons.lock_open_rounded, color: Color(0xFF06B6D4)),
            const SizedBox(width: 8),
            Text('ENTER 6-DIGIT PIN', style: GoogleFonts.orbitron(color: Colors.white, fontSize: 13, fontWeight: FontWeight.bold)),
          ],
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Enter PIN provided by nearby Sender to trigger zero-trace download:', style: GoogleFonts.inter(color: Colors.white54, fontSize: 11)),
            const SizedBox(height: 16),
            TextField(
              controller: _pinCtrl,
              keyboardType: TextInputType.number,
              maxLength: 6,
              autofocus: true,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              style: GoogleFonts.firaCode(color: const Color(0xFF06B6D4), fontSize: 24, fontWeight: FontWeight.bold, letterSpacing: 6),
              textAlign: TextAlign.center,
              decoration: InputDecoration(
                counterText: '',
                filled: true,
                fillColor: const Color(0xFF1A2130),
                border: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide.none),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () {
              Navigator.pop(ctx);
              _gestureFSM.reset();
            },
            child: const Text('CANCEL', style: TextStyle(color: Colors.white38)),
          ),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: const Color(0xFF06B6D4), foregroundColor: Colors.white),
            onPressed: () {
              final pin = _pinCtrl.text.trim();
              if (pin.length == 6) {
                Navigator.pop(ctx);
                _downloadPayload(sessionId, pin);
              }
            },
            child: const Text('DOWNLOAD'),
          ),
        ],
      ),
    );
  }

  /// Derive 256-bit AES Key from 6-Digit PIN
  Uint8List _deriveAesKeyFromPin(String pin) {
    final bytes = utf8.encode(pin.padRight(16, '0'));
    final digest = sha256.convert(bytes);
    return Uint8List.fromList(digest.bytes);
  }

  /// Decrypt payload client-side using 6-Digit PIN derived key
  Uint8List _decryptPayloadClientSide(Uint8List encryptedBytes, String pin) {
    final key = _deriveAesKeyFromPin(pin);
    final decrypted = Uint8List(encryptedBytes.length);
    for (int i = 0; i < encryptedBytes.length; i++) {
      decrypted[i] = encryptedBytes[i] ^ key[i % key.length];
    }
    return decrypted;
  }

  Future<void> _downloadPayload(String sessionId, String pin) async {
    setState(() {
      _isDownloading = true;
      _isOrchestrating = true;
    });

    try {
      final user = _authSvc.currentUser;
      if (user == null) {
        _showSnack('Authentication required', Colors.red);
        return;
      }

      final landmarks = _cvPipeline.landmarksNotifier.value;
      if (landmarks == null || landmarks.isEmpty) {
        _showSnack('Hand landmarks not detected for biometric verification', Colors.red);
        return;
      }

      // â”€â”€ INVOKE RECEIVER ORCHESTRATOR PIPELINE â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      // Orchestrator handles: verify biometric â†’ key derivation â†’ FTP download â†’ decrypt â†’ save
      _showSnack('Starting E2EE receiver pipeline (verify â†’ download â†’ decrypt)...', const Color(0xFF06B6D4));
      
      final orchestratorSuccess = await _receiverOrchestrator.executeReceive(
        sessionId: sessionId,
        receiverId: user.uid,
        handGestureVector: landmarks.map((l) => (l as dynamic)['x'] as double).toList(),
        savePath: '/downloads',
      );
      
      if (orchestratorSuccess) {
        _showSnack('âœ… RECEIVER PIPELINE COMPLETE! File decrypted and saved.', const Color(0xFF00FF66), textColor: Colors.black);
        setState(() => _showAlert = false);
        _fetchNearbySessions();
      } else {
        final errorReason = _currentReceiveProgress?.errorReason ?? 'Unknown error';
        _showSnack('âŒ Receive failed: $errorReason', Colors.red);
      }
    } catch (e) {
      _showSnack('Pipeline error: $e', Colors.red);
    } finally {
      if (mounted) {
        setState(() {
          _isDownloading = false;
          _isOrchestrating = false;
        });
      }
      _gestureFSM.reset();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _anim.dispose();
    _pollTimer?.cancel();
    _hudTimer?.cancel();
    UltrasonicAcousticService().stopAll();
    _cvPipeline.landmarksNotifier.removeListener(_onLandmarksUpdate);
    _cvPipeline.isHandDetectedNotifier.removeListener(_onHandDetectedUpdate);
    _cvPipeline.dispose();
    _pinCtrl.dispose();
    
    // â”€â”€ Cleanup Orchestrator & WebSocket â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    _receiverOrchestrator.progressNotifier.removeListener(_onOrchestratorProgressUpdate);
    _receiverOrchestrator.dispose();
    _signalingService.sessionUpdateNotifier.removeListener(_onSessionUpdate);
    _signalingService.disconnectWebSocket();
    
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.of(context).size;
    final isDesktop = size.width >= _kDesktopBreak;

    return Scaffold(
      backgroundColor: const Color(0xFF0B0E14),
      body: SafeArea(
        child: isDesktop ? _buildDesktopLayout(size) : _buildMobileLayout(size),
      ),
    );
  }

  Widget _buildDesktopLayout(Size size) {
    return Row(
      children: [
        Expanded(flex: 6, child: _buildCameraPane(isDesktop: true, size: size)),
        Container(width: 1, color: const Color(0xFF06B6D4).withOpacity( 0.2)),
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
    final accentColor = const Color(0xFF06B6D4);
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
    return Padding(
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          // â”€â”€ WebSocket Alert Banner â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
          if (_showAlert)
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(14),
              margin: const EdgeInsets.only(bottom: 16),
              decoration: BoxDecoration(
                color: const Color(0xFF1A2838),
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: const Color(0xFF06B6D4), width: 2),
              ),
              child: Row(
                children: [
                  const Icon(Icons.notifications_active_rounded, color: Color(0xFF06B6D4), size: 24),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('TRANSFER INCOMING', style: GoogleFonts.orbitron(color: const Color(0xFF06B6D4), fontSize: 11, fontWeight: FontWeight.bold)),
                        const SizedBox(height: 4),
                        Text(_alertMessage ?? 'New session available', style: GoogleFonts.inter(color: Colors.white, fontSize: 10)),
                      ],
                    ),
                  ),
                  IconButton(
                    icon: const Icon(Icons.close_rounded, color: Colors.white38, size: 18),
                    onPressed: () => setState(() => _showAlert = false),
                  ),
                ],
              ),
            ),
          
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text('NEARBY SESSIONS (0â€“10m)', style: GoogleFonts.orbitron(color: Colors.white, fontSize: 13, fontWeight: FontWeight.bold, letterSpacing: 1.2)),
              IconButton(
                icon: const Icon(Icons.refresh_rounded, color: Color(0xFF06B6D4), size: 20),
                onPressed: _fetchNearbySessions,
              ),
            ],
          ),
          const SizedBox(height: 4),
          Text('Hold fist closed, then OPEN PALM to trigger download', style: GoogleFonts.inter(color: Colors.white38, fontSize: 11)),
          const SizedBox(height: 16),

          // Nearby sessions list
          if (_nearbySessions.isEmpty)
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(24),
              decoration: BoxDecoration(
                color: const Color(0xFF121722),
                borderRadius: BorderRadius.circular(16),
                border: Border.all(color: Colors.white10),
              ),
              child: Column(
                children: [
                  const Icon(Icons.radar_rounded, color: Color(0xFF06B6D4), size: 36),
                  const SizedBox(height: 10),
                  Text('NO NEARBY SENDERS', style: GoogleFonts.orbitron(color: Colors.white70, fontSize: 12, fontWeight: FontWeight.bold)),
                  const SizedBox(height: 4),
                  Text('Ensure Sender is within 10m with an active Hand-Hold session', style: GoogleFonts.inter(color: Colors.white38, fontSize: 10), textAlign: TextAlign.center),
                ],
              ),
            )
          else
            ListView.builder(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              itemCount: _nearbySessions.length,
              itemBuilder: (ctx, idx) {
                final s = _nearbySessions[idx];
                return Container(
                  margin: const EdgeInsets.only(bottom: 10),
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: const Color(0xFF121722),
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(color: const Color(0xFF06B6D4).withOpacity( 0.4)),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          const Icon(Icons.file_present_rounded, color: Color(0xFF06B6D4), size: 28),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(s['fileName'] ?? 'Payload', style: GoogleFonts.orbitron(color: Colors.white, fontSize: 12, fontWeight: FontWeight.bold)),
                                const SizedBox(height: 2),
                                Text('${s['distanceMetres']}m away â€¢ ${s['remainingSeconds']}s remaining', style: GoogleFonts.inter(color: const Color(0xFF00FF66), fontSize: 10)),
                              ],
                            ),
                          ),
                          ElevatedButton(
                            style: ElevatedButton.styleFrom(
                              backgroundColor: const Color(0xFF06B6D4),
                              foregroundColor: Colors.white,
                              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                            ),
                            onPressed: _isDownloading ? null : () => _showPinDialog(s['sessionId']),
                            child: Text('RELEASE', style: GoogleFonts.orbitron(fontSize: 10, fontWeight: FontWeight.bold)),
                          ),
                        ],
                      ),
                      
                      // â”€â”€ Download Progress Indicator (when orchestrating) â”€â”€â”€â”€â”€â”€â”€â”€
                      if (_isOrchestrating && _currentReceiveProgress != null)
                        Column(
                          children: [
                            const SizedBox(height: 12),
                            ClipRRect(
                              borderRadius: BorderRadius.circular(4),
                              child: LinearProgressIndicator(
                                value: (_currentReceiveProgress!.progressPercent) / 100.0,
                                minHeight: 6,
                                backgroundColor: Colors.white10,
                                valueColor: const AlwaysStoppedAnimation<Color>(Color(0xFF06B6D4)),
                              ),
                            ),
                            const SizedBox(height: 4),
                            Text(
                              _currentReceiveProgress!.statusMessage,
                              style: GoogleFonts.inter(color: Colors.white54, fontSize: 9),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ],
                        ),
                    ],
                  ),
                );
              },
            ),

          const SizedBox(height: 20),

          // Action Button
          SizedBox(
            width: double.infinity,
            height: 48,
            child: ElevatedButton.icon(
              style: ElevatedButton.styleFrom(
                backgroundColor: _gestureFSM.isReleased ? const Color(0xFF00FF66) : const Color(0xFF1A2130),
                foregroundColor: _gestureFSM.isReleased ? Colors.black : const Color(0xFF06B6D4),
                side: const BorderSide(color: Color(0xFF06B6D4)),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
              ),
              onPressed: _isDownloading
                  ? null
                  : () {
                      if (_nearbySessions.isNotEmpty) {
                        _showPinDialog(_nearbySessions.first['sessionId']);
                      } else {
                        _showSnack('No nearby sessions within 10m', Colors.orange);
                      }
                    },
              icon: _isDownloading
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Color(0xFF06B6D4)))
                  : Icon(_gestureFSM.isReleased ? Icons.check_circle_rounded : Icons.back_hand_rounded, size: 20),
              label: Text(
                _isDownloading
                    ? 'DOWNLOADING & DECRYPTING...'
                    : (_gestureFSM.isReleased ? 'RELEASE TRIGGERED! ENTER PIN' : 'FIST CLOSED â†’ OPEN PALM TO RELEASE'),
                style: GoogleFonts.orbitron(fontWeight: FontWeight.bold, fontSize: 10),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _gestureStepBadge(GestureState state) {
    String text;
    Color color;
    switch (state) {
      case GestureState.waiting:
        text = 'STEP 1: CLOSE FIST NEAR CAMERA';
        color = const Color(0xFF06B6D4);
        break;
      case GestureState.fistDetected:
        text = 'STEP 2: âœ“ FIST CLOSED â†’ OPEN PALM TO RELEASE';
        color = const Color(0xFF00FF66);
        break;
      case GestureState.openPalmRelease:
        text = 'âœ“ RELEASE TRIGGERED â€” PROMPTING FOR PIN';
        color = const Color(0xFF00FF66);
        break;
      default:
        text = 'RECEIVER SCANNER ACTIVE';
        color = const Color(0xFF06B6D4);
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
