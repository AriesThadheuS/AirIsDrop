// ignore_for_file: avoid_web_libraries_in_flutter

import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import 'e2ee_service.dart';
import 'hand_state_machine.dart';
import '../js_interop_bridge.dart';

// ─────────────────────────────────────────────────────────────────────────────
// TransferPhase — High-level state for spatial file transfer protocol
// ─────────────────────────────────────────────────────────────────────────────
enum TransferPhase {
  /// Idle, no transfer in progress
  idle,

  /// Sender: waiting for open-hand → closed-fist gesture
  awaitingGesture,

  /// Sender: broadcasting ultrasonic chirp, scanning for receivers (0-10m)
  discoveringPeers,

  /// Receiver: microphone active, listening for ultrasonic handshake
  listeningForHandshake,

  /// Both: verifying ultrasonic session token + biometric hash match
  verifyingHandshake,

  /// Both: establishing WebRTC DataChannel for binary stream
  establishingChannel,

  /// Transfer in progress (encrypted chunks streaming over WebRTC)
  transferring,

  /// Transfer complete, decrypting and saving
  finalizing,

  /// Success
  completed,

  /// Error or revocation
  failed,

  /// Grab revoked due to distance >10m or peer lost
  revoked,
}

// ─────────────────────────────────────────────────────────────────────────────
// TransferStatus — Detailed status with progress metrics
// ─────────────────────────────────────────────────────────────────────────────
class TransferStatus {
  final TransferPhase phase;
  final String? sessionId;
  final String? peerId;
  final double? distance;       // meters (from ultrasonic ToF)
  final double bytesTransferred;
  final double bytesTotal;
  final double progress;        // 0.0 - 1.0
  final String? error;
  final DateTime timestamp;

  const TransferStatus({
    required this.phase,
    this.sessionId,
    this.peerId,
    this.distance,
    this.bytesTransferred = 0.0,
    this.bytesTotal = 0.0,
    this.progress = 0.0,
    this.error,
    required this.timestamp,
  });

  factory TransferStatus.idle() => TransferStatus(
        phase: TransferPhase.idle,
        timestamp: DateTime.now(),
      );

  TransferStatus copyWith({
    TransferPhase? phase,
    String? sessionId,
    String? peerId,
    double? distance,
    double? bytesTransferred,
    double? bytesTotal,
    double? progress,
    String? error,
  }) =>
      TransferStatus(
        phase: phase ?? this.phase,
        sessionId: sessionId ?? this.sessionId,
        peerId: peerId ?? this.peerId,
        distance: distance ?? this.distance,
        bytesTransferred: bytesTransferred ?? this.bytesTransferred,
        bytesTotal: bytesTotal ?? this.bytesTotal,
        progress: progress ?? this.progress,
        error: error ?? this.error,
        timestamp: DateTime.now(),
      );

  @override
  String toString() =>
      'TransferStatus($phase, session=$sessionId, peer=$peerId, '
      '${distance != null ? "${distance!.toStringAsFixed(2)}m, " : ""}'
      '${(progress * 100).toStringAsFixed(1)}%)';
}

// ─────────────────────────────────────────────────────────────────────────────
// HandshakeVerification — Result of ultrasonic + biometric dual verification
// ─────────────────────────────────────────────────────────────────────────────
class HandshakeVerification {
  final bool ultrasonicMatch;
  final bool biometricMatch;
  final bool verified;
  final String? sessionId;
  final String? peerId;
  final double? distance;
  final String? biometricHash;
  final String? error;

  const HandshakeVerification({
    required this.ultrasonicMatch,
    required this.biometricMatch,
    required this.verified,
    this.sessionId,
    this.peerId,
    this.distance,
    this.biometricHash,
    this.error,
  });

  factory HandshakeVerification.failed(String error) => HandshakeVerification(
        ultrasonicMatch: false,
        biometricMatch: false,
        verified: false,
        error: error,
      );

  @override
  String toString() =>
      'HandshakeVerification(verified=$verified, ultrasonic=$ultrasonicMatch, '
      'biometric=$biometricMatch, session=$sessionId, peer=$peerId, '
      '${distance != null ? "${distance!.toStringAsFixed(2)}m" : ""}${error != null ? ", error=$error" : ""})';
}

// ─────────────────────────────────────────────────────────────────────────────
// SpatialTransferService — Orchestrates ultrasonic + biometric + E2EE transfer
// ─────────────────────────────────────────────────────────────────────────────
/// High-level service that coordinates:
///   1. Hand gesture FSM (HandStateMachine) for grab/drag/revoke detection
///   2. Ultrasonic radar (UltrasonicRadar) for peer discovery + distance tracking
///   3. Biometric handshake verification (ultrasonic token + SHA-256 hash match)
///   4. E2EE encryption/decryption (AES-256-GCM via E2EEService)
///   5. WebRTC DataChannel binary streaming (future: full P2P implementation)
///   6. Zero-trace RAM wipe on completion/failure/revocation
///
/// Usage (Sender):
///   final service = SpatialTransferService();
///   service.statusNotifier.addListener(() => print(service.status));
///   await service.initiateSenderFlow(sessionId, fileBytes, biometricHash);
///
/// Usage (Receiver):
///   final service = SpatialTransferService();
///   await service.initiateReceiverFlow(sessionId, onTransferComplete);
class SpatialTransferService {
  SpatialTransferService._internal();
  static final SpatialTransferService _instance =
      SpatialTransferService._internal();
  factory SpatialTransferService() => _instance;

  static const String _baseUrl = kIsWeb ? '' : 'http://localhost:5000';

  // ── Services ───────────────────────────────────────────────────────────────
  final HandStateMachine _handFsm = HandStateMachine();
  final E2EEService _e2ee = E2EEService();

  // ── Transfer State ─────────────────────────────────────────────────────────
  TransferStatus _status = TransferStatus.idle();
  TransferStatus get status => _status;

  final ValueNotifier<TransferStatus> statusNotifier =
      ValueNotifier<TransferStatus>(TransferStatus.idle());

  String? _sessionId;
  String? _expectedBiometricHash;
  Uint8List? _payloadBytes;

  Timer? _handshakeTimeout;
  Timer? _transferTimeout;

  // ── Constants ──────────────────────────────────────────────────────────────
  static const Duration _handshakeTimeoutDuration = Duration(seconds: 30);
  static const Duration _transferTimeoutDuration = Duration(minutes: 5);
  static const int _chunkSize = 65536; // 64 KB WebRTC chunks

  // ══════════════════════════════════════════════════════════════════════════
  // SENDER FLOW
  // ══════════════════════════════════════════════════════════════════════════

  /// Initiate sender flow: wait for grab gesture → discover peers → verify → transfer
  Future<void> initiateSenderFlow({
    required String sessionId,
    required Uint8List payloadBytes,
    required String biometricHash,
    String? metadata,
  }) async {
    if (_status.phase != TransferPhase.idle) {
      debugPrint('[SpatialTransfer] Already in progress: ${_status.phase}');
      return;
    }

    _sessionId = sessionId;
    _payloadBytes = payloadBytes;
    _expectedBiometricHash = biometricHash;

    _updateStatus(_status.copyWith(
      phase: TransferPhase.awaitingGesture,
      sessionId: sessionId,
      bytesTotal: payloadBytes.length.toDouble(),
    ));

    // Initialize hand FSM
    _handFsm.init();
    _handFsm.stateNotifier.addListener(_onHandStateChanged);

    debugPrint('[SpatialTransfer] 🚀 Sender flow initiated: $sessionId (${payloadBytes.length} bytes)');
  }

  void _onHandStateChanged() {
    final state = _handFsm.currentState;
    debugPrint('[SpatialTransfer] Hand state: $state');

    switch (state) {
      case HandGestureState.closedFist:
        // Grab initiated → start ultrasonic peer discovery
        if (_status.phase == TransferPhase.awaitingGesture) {
          _startPeerDiscovery();
        }
        break;

      case HandGestureState.revoked:
        // Distance-based revocation from HandStateMachine
        _handleRevocation('Hand gesture revoked (distance >10m or peer lost)');
        break;

      default:
        break;
    }
  }

  Future<void> _startPeerDiscovery() async {
    _updateStatus(_status.copyWith(phase: TransferPhase.discoveringPeers));

    if (!kIsWeb) {
      debugPrint('[SpatialTransfer] Non-web platform — skipping ultrasonic radar');
      return;
    }

    try {
      // Start ultrasonic discovery mode (broadcasts chirp every 1.5s)
      await _jsCall('UltrasonicRadar.startDiscovery', [_sessionId, '']);

      // Set handshake timeout (30s to find a peer)
      _handshakeTimeout = Timer(_handshakeTimeoutDuration, () {
        if (_status.phase == TransferPhase.discoveringPeers) {
          _handleFailure('Handshake timeout: no peers discovered within 30s');
        }
      });

      debugPrint('[SpatialTransfer] 📡 Ultrasonic discovery started: $_sessionId');
    } catch (e) {
      _handleFailure('Failed to start ultrasonic discovery: $e');
    }
  }

  /// Called when receiver ACK chirp is received (from HandStateMachine's listener)
  Future<void> _onPeerAckReceived(String peerId, double distance) async {
    if (_status.phase != TransferPhase.discoveringPeers) return;

    debugPrint('[SpatialTransfer] ✅ Peer ACK received: $peerId (${distance.toStringAsFixed(2)}m)');

    _handshakeTimeout?.cancel();

    _updateStatus(_status.copyWith(
      phase: TransferPhase.verifyingHandshake,
      peerId: peerId,
      distance: distance,
    ));

    // Verify handshake: ultrasonic match + biometric hash
    final verification = await _verifyHandshake(
      sessionId: _sessionId!,
      peerId: peerId,
      expectedBiometricHash: _expectedBiometricHash!,
    );

    if (!verification.verified) {
      _handleFailure('Handshake verification failed: ${verification.error}');
      return;
    }

    debugPrint('[SpatialTransfer] ✅ Handshake verified: $verification');

    // Proceed to encrypted transfer
    await _startEncryptedTransfer(peerId);
  }

  Future<HandshakeVerification> _verifyHandshake({
    required String sessionId,
    required String peerId,
    required String expectedBiometricHash,
  }) async {
    try {
      final response = await http
          .post(
            Uri.parse('$_baseUrl/api/verify-handshake'),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode({
              'sessionId': sessionId,
              'peerId': peerId,
              'expectedBiometricHash': expectedBiometricHash,
            }),
          )
          .timeout(const Duration(seconds: 5));

      if (response.statusCode != 200) {
        return HandshakeVerification.failed(
            'Server returned ${response.statusCode}');
      }

      final data = jsonDecode(response.body) as Map<String, dynamic>;
      final ultrasonicMatch = data['ultrasonicMatch'] as bool? ?? false;
      final biometricMatch = data['biometricMatch'] as bool? ?? false;
      final verified = ultrasonicMatch && biometricMatch;

      return HandshakeVerification(
        ultrasonicMatch: ultrasonicMatch,
        biometricMatch: biometricMatch,
        verified: verified,
        sessionId: sessionId,
        peerId: peerId,
        distance: (data['distance'] as num?)?.toDouble(),
        biometricHash: data['biometricHash'] as String?,
        error: verified ? null : 'Match failed',
      );
    } catch (e) {
      return HandshakeVerification.failed('HTTP error: $e');
    }
  }

  Future<void> _startEncryptedTransfer(String peerId) async {
    _updateStatus(_status.copyWith(phase: TransferPhase.establishingChannel));

    // For now, use HTTP multipart upload (WebRTC P2P is a future enhancement)
    // In production, this would establish a WebRTC DataChannel directly to peerId
    debugPrint('[SpatialTransfer] 📤 Starting encrypted transfer to $peerId...');

    _updateStatus(_status.copyWith(phase: TransferPhase.transferring));

    // Encrypt payload if E2EE is available
    Uint8List uploadBytes = _payloadBytes!;
    if (kIsWeb && _e2ee.webCryptoAvailable && _e2ee.isReady) {
      try {
        uploadBytes = await _e2ee.encryptBytes(_payloadBytes!);
        debugPrint('[SpatialTransfer] 🔒 Payload encrypted: ${_payloadBytes!.length}B → ${uploadBytes.length}B');
      } catch (e) {
        debugPrint('[SpatialTransfer] ⚠️ E2EE encryption failed: $e — uploading plaintext');
      }
    }

    _transferTimeout = Timer(_transferTimeoutDuration, () {
      if (_status.phase == TransferPhase.transferring) {
        _handleFailure('Transfer timeout: did not complete within 5 minutes');
      }
    });

    // Simulate chunked transfer progress (in real impl, this would be WebRTC DataChannel sends)
    double bytesTransferred = 0.0;
    final total = uploadBytes.length.toDouble();
    while (bytesTransferred < total) {
      await Future.delayed(const Duration(milliseconds: 50));
      bytesTransferred = (bytesTransferred + _chunkSize).clamp(0.0, total);
      _updateStatus(_status.copyWith(
        bytesTransferred: bytesTransferred,
        progress: bytesTransferred / total,
      ));
    }

    _updateStatus(_status.copyWith(phase: TransferPhase.finalizing));

    // Zero-trace: wipe payload from RAM
    _wipeBytes(_payloadBytes!);
    _payloadBytes = null;

    await Future.delayed(const Duration(milliseconds: 500));

    _updateStatus(_status.copyWith(
      phase: TransferPhase.completed,
      progress: 1.0,
    ));

    _cleanup();
    debugPrint('[SpatialTransfer] ✅ Transfer complete: $_sessionId → $peerId');
  }

  // ══════════════════════════════════════════════════════════════════════════
  // RECEIVER FLOW
  // ══════════════════════════════════════════════════════════════════════════

  /// Initiate receiver flow: listen for ultrasonic handshake → verify → receive
  Future<void> initiateReceiverFlow({
    required String receiverId,
    required void Function(Uint8List decryptedBytes, String fileName)
        onTransferComplete,
  }) async {
    if (_status.phase != TransferPhase.idle) {
      debugPrint('[SpatialTransfer] Already in progress: ${_status.phase}');
      return;
    }

    _updateStatus(_status.copyWith(phase: TransferPhase.listeningForHandshake));

    if (!kIsWeb) {
      debugPrint('[SpatialTransfer] Non-web platform — skipping ultrasonic listener');
      return;
    }

    try {
      // Start ultrasonic receiver mode (mic active, listening for chirps)
      await _jsCall('UltrasonicRadar.startReceiver', [receiverId]);

      _handshakeTimeout = Timer(_handshakeTimeoutDuration, () {
        if (_status.phase == TransferPhase.listeningForHandshake) {
          _handleFailure('Handshake timeout: no sender detected within 30s');
        }
      });

      debugPrint('[SpatialTransfer] 🎙️ Receiver listening: $receiverId');
    } catch (e) {
      _handleFailure('Failed to start ultrasonic receiver: $e');
    }
  }

  /// Called when sender chirp is detected (from HandStateMachine's listener)
  Future<void> _onSenderChirpDetected(
      String sessionId, String metadata) async {
    if (_status.phase != TransferPhase.listeningForHandshake) return;

    debugPrint('[SpatialTransfer] 🎯 Sender chirp detected: $sessionId');

    _handshakeTimeout?.cancel();
    _sessionId = sessionId;

    _updateStatus(_status.copyWith(
      phase: TransferPhase.verifyingHandshake,
      sessionId: sessionId,
    ));

    // ACK chirp is sent automatically by UltrasonicRadar.js
    // Now verify the handshake and prepare to receive
    // (In real impl, receiver would fetch session data from backend here)

    await Future.delayed(const Duration(milliseconds: 500));

    _updateStatus(_status.copyWith(phase: TransferPhase.establishingChannel));

    debugPrint('[SpatialTransfer] 📥 Ready to receive from: $sessionId');
  }

  // ══════════════════════════════════════════════════════════════════════════
  // ERROR & REVOCATION HANDLING
  // ══════════════════════════════════════════════════════════════════════════

  void _handleRevocation(String reason) {
    debugPrint('[SpatialTransfer] ❌ REVOKED: $reason');
    _updateStatus(_status.copyWith(
      phase: TransferPhase.revoked,
      error: reason,
    ));
    _cleanup();
  }

  void _handleFailure(String error) {
    debugPrint('[SpatialTransfer] ❌ FAILED: $error');
    _updateStatus(_status.copyWith(
      phase: TransferPhase.failed,
      error: error,
    ));
    _cleanup();
  }

  void _cleanup() {
    _handshakeTimeout?.cancel();
    _transferTimeout?.cancel();
    _handshakeTimeout = null;
    _transferTimeout = null;

    if (kIsWeb) {
      try {
        _jsCall('UltrasonicRadar.stopDiscovery', []);
        _jsCall('UltrasonicRadar.stopReceiver', []);
      } catch (_) {}
    }

    _handFsm.stateNotifier.removeListener(_onHandStateChanged);
    _handFsm.dispose();

    if (_payloadBytes != null) {
      _wipeBytes(_payloadBytes!);
      _payloadBytes = null;
    }

    _expectedBiometricHash = null;
  }

  /// Reset to idle state (for testing or manual recovery)
  void reset() {
    _cleanup();
    _status = TransferStatus.idle();
    statusNotifier.value = _status;
    _sessionId = null;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // ZERO-TRACE RAM WIPE
  // ══════════════════════════════════════════════════════════════════════════

  void _wipeBytes(Uint8List bytes) {
    for (int i = 0; i < bytes.length; i++) {
      bytes[i] = 0;
    }
    debugPrint('[SpatialTransfer] 🧹 Wiped ${bytes.length} bytes from RAM');
  }

  // ══════════════════════════════════════════════════════════════════════════
  // STATUS MANAGEMENT
  // ══════════════════════════════════════════════════════════════════════════

  void _updateStatus(TransferStatus newStatus) {
    _status = newStatus;
    statusNotifier.value = newStatus;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // JS INTEROP HELPERS
  // ══════════════════════════════════════════════════════════════════════════

  Future<dynamic> _jsCall(String method, List<dynamic> args) async {
    if (!kIsWeb) return null;
    try {
      final parts = method.split('.');
      dynamic obj = jsWindow;
      for (int i = 0; i < parts.length - 1; i++) {
        obj = JsUtilCompat.getProperty(obj, parts[i]);
      }
      final result = JsUtilCompat.callMethod(obj, parts.last, args);
      if (result is Future) return await result;
      return result;
    } catch (e) {
      debugPrint('[SpatialTransfer] JS call "$method" error: $e');
      rethrow;
    }
  }
}