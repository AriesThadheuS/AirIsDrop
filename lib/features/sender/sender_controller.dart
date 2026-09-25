import 'dart:async';
import 'package:flutter/foundation.dart';
import '../../core/gesture_fsm.dart';
import '../../core/services/ultrasonic_acoustic_service.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// SenderController — Manages Sender State Lifecycle & Ultrasonic Speaker Role
/// ─────────────────────────────────────────────────────────────────────────────
class SenderController extends ChangeNotifier {
  final UltrasonicAcousticService _acousticService = UltrasonicAcousticService();
  final GestureFSM gestureFSM = GestureFSM(mode: GestureMode.sender);

  String? _sessionId;
  String? _pin;
  bool _isBroadcasting = false;

  String? get sessionId => _sessionId;
  String? get pin => _pin;
  bool get isBroadcasting => _isBroadcasting;

  /// Trigger Condition: Hand-Grab gesture completion & payload staging
  Future<void> onPayloadStaged({
    required String sessionId,
    required String pin,
  }) async {
    _sessionId = sessionId;
    _pin = pin;

    // Hardware Role: SPEAKER (Transmitter)
    _isBroadcasting = true;
    notifyListeners();

    await _acousticService.startTransmitter(
      sessionId: sessionId,
      pin: pin,
    );
  }

  /// Stop Condition: Session expiration (60s TTL), transfer completion, or page unmount
  Future<void> stopBroadcasting() async {
    if (_isBroadcasting) {
      _isBroadcasting = false;
      await _acousticService.stopTransmitter();
      notifyListeners();
    }
  }

  @override
  void dispose() {
    stopBroadcasting();
    _acousticService.stopAll();
    super.dispose();
  }
}
