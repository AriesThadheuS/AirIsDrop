import 'dart:async';
import 'package:flutter/foundation.dart';
import '../../core/gesture_fsm.dart';
import '../../core/services/ultrasonic_acoustic_service.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// ReceiverController — Manages Receiver State Lifecycle & Ultrasonic Microphone Role
/// ─────────────────────────────────────────────────────────────────────────────
class ReceiverController extends ChangeNotifier {
  final UltrasonicAcousticService _acousticService = UltrasonicAcousticService();
  final GestureFSM gestureFSM = GestureFSM(mode: GestureMode.receiver);

  bool _isListening = false;
  bool _isAcousticVerified = false;
  String? _verifiedSessionId;
  String? _statusMessage;

  bool get isListening => _isListening;
  bool get isAcousticVerified => _isAcousticVerified;
  String? get verifiedSessionId => _verifiedSessionId;
  String? get statusMessage => _statusMessage;

  /// Trigger Condition: Navigation to ReceiverPage / DiscoveryScreen
  Future<void> startDiscovery({
    required String sessionId,
    double? lat,
    double? lon,
  }) async {
    _isListening = true;
    _isAcousticVerified = false;
    _statusMessage = 'Listening for 18.5kHz–20kHz acoustic handshake...';
    notifyListeners();

    // Hardware Role: MICROPHONE (Listener)
    await _acousticService.startReceiver(
      sessionId: sessionId,
      lat: lat,
      lon: lon,
      onVerified: (verified, message) {
        if (verified) {
          _isListening = false;
          _isAcousticVerified = true;
          _verifiedSessionId = sessionId;
          _statusMessage = message ?? 'Proximity acoustic handshake verified!';
          notifyListeners();
        }
      },
    );
  }

  /// Stop Condition: Page unmount or completed stream decryption
  Future<void> stopDiscovery() async {
    if (_isListening) {
      _isListening = false;
      await _acousticService.stopReceiver();
      notifyListeners();
    }
  }

  @override
  void dispose() {
    stopDiscovery();
    _acousticService.stopAll();
    super.dispose();
  }
}
