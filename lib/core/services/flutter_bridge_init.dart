// ─────────────────────────────────────────────────────────────────────────────
// FlutterBridgeInit — Production Bridge Initialization
// Spatial Radar Engine + Hand FSM + Spatial Transfer + Python Vision Backend
//
// This module initializes the complete ultrasonic spatial transfer system:
//   1. Web audio ultrasonic transceiver (18-21kHz FSK)
//   2. Hand gesture state machine (5-state: idle→grab→close→drag→revoked)
//   3. Spatial transfer orchestrator (dual-layer handshake: ultrasonic+biometric)
//   4. Python vision backend (FastAPI WebSocket /ws/spatial-stream/{client_id})
//   5. Express verify endpoint (/api/verify-handshake)
//
// Usage:
//   final bridge = await FlutterBridgeInit.initialize(
//     mode: BridgeMode.sender,
//     userId: 'user-123',
//     sessionId: 'session-456',
//   );
//   await bridge.startDiscovery();
//   bridge.onUltrasonicMatch((token, distance) => _handleMatch(token, distance));
// ─────────────────────────────────────────────────────────────────────────────

import 'dart:async';
import 'dart:convert';
import 'package:web/web.dart' as web;
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import '../js_interop_bridge.dart';
import '../normalization.dart';

import 'hand_state_machine.dart';
import 'spatial_transfer_service.dart';
import 'python_vision_bridge.dart';

enum BridgeMode { sender, receiver }

class FlutterBridgeInit {
  static const String _kWebAudioScript = 'web/ultrasonic_engine.js';
  static const String _kApiBaseUrl = 'https://api.airisdrop.com';
  static const String _kApiVerifyHandshake = '/api/verify-handshake';

  // ── Instance state ─────────────────────────────────────────────────────────
  final BridgeMode mode;
  final String userId;
  final String sessionId;
  final String? firebaseToken;
  final bool isProduction;

  late HandStateMachine _handFsm;
  late SpatialTransferService _spatialTransfer;
  late PythonVisionBridge _visionBridge;

  bool _initialized = false;
  StreamSubscription? _ultrasonicSub;
  StreamSubscription? _handEventSub;
  StreamSubscription? _transferSub;

  // Public event streams
  final _ultrasonicMatchController = StreamController<UltrasonicMatchEvent>.broadcast();
  final _handGestureController = StreamController<HandGestureEvent>.broadcast();
  final _transferProgressController = StreamController<TransferProgressEvent>.broadcast();
  final _revokedController = StreamController<RevokeEvent>.broadcast();

  Stream<UltrasonicMatchEvent> get onUltrasonicMatch => _ultrasonicMatchController.stream;
  Stream<HandGestureEvent> get onHandGesture => _handGestureController.stream;
  Stream<TransferProgressEvent> get onTransferProgress => _transferProgressController.stream;
  Stream<RevokeEvent> get onRevoked => _revokedController.stream;

  FlutterBridgeInit._({
    required this.mode,
    required this.userId,
    required this.sessionId,
    this.firebaseToken,
    this.isProduction = true,
  });

  /// Factory constructor for initialization (awaitable, production-ready)
  static Future<FlutterBridgeInit> initialize({
    required BridgeMode mode,
    required String userId,
    required String sessionId,
    String? firebaseToken,
    bool isProduction = true,
  }) async {
    final bridge = FlutterBridgeInit._(
      mode: mode,
      userId: userId,
      sessionId: sessionId,
      firebaseToken: firebaseToken,
      isProduction: isProduction,
    );

    await bridge._setup();
    return bridge;
  }

  /// Initialize all subsystems: web audio, hand FSM, spatial transfer, vision backend
  Future<void> _setup() async {
    if (_initialized) return;

    try {
      // Step 1: Load ultrasonic engine from web/ultrasonic_engine.js
      await _loadUltrasonicEngine();

      // Step 2: Initialize hand state machine (Dart, no JS bridge needed)
      _handFsm = HandStateMachine();
      _handFsm.init();

      // Step 3: Initialize spatial transfer orchestrator (Dart)
      _spatialTransfer = SpatialTransferService();

      // Step 4: Initialize Python vision backend bridge (WebSocket) — singleton pattern
      _visionBridge = PythonVisionBridge();

      // Step 5: Wire event listeners
      _wireUltrasonicEvents();
      _wireHandGestureEvents();
      _wireTransferEvents();

      _initialized = true;
      _log('Bridge initialized successfully (mode=$mode, userId=$userId)');
    } catch (e) {
      _error('Bridge initialization failed: $e');
      rethrow;
    }
  }

  /// Load web/ultrasonic_engine.js and verify UltrasonicRadar singleton
  Future<void> _loadUltrasonicEngine() async {
    if (kIsWeb) {
      try {
        // Check if UltrasonicRadar is already loaded in window
        final dynamic window = JsUtilCompat.getProperty(jsWindow, 'UltrasonicRadar');
        if (window != null) {
          _log('UltrasonicRadar already loaded');
          return;
        }

        // Load script dynamically
        final script = web.HTMLScriptElement()
          ..src = _kWebAudioScript
          ..type = 'text/javascript'
          ..async = true;

        await _scriptLoadFuture(script);
        _log('Ultrasonic engine loaded: web/ultrasonic_engine.js');
      } catch (e) {
        _error('Failed to load ultrasonic engine: $e');
        rethrow;
      }
    }
  }

  /// Awaitable script load completion
  Future<void> _scriptLoadFuture(web.HTMLScriptElement script) {
    final completer = Completer<void>();
    script.onLoad.listen((_) => completer.complete());
    script.onError.listen((e) => completer.completeError('Script load error: $e'));
    web.document.head!.append(script);
    return completer.future;
  }

  /// Wire ultrasonic receiver → onUltrasonicMatch events
  void _wireUltrasonicEvents() {
    if (!kIsWeb) return;

    try {
      final dynamic window = JsUtilCompat.getProperty(jsWindow, 'UltrasonicRadar');
      final dynamic callbacks = JsUtilCompat.getProperty(window, 'callbacks');

      if (callbacks != null) {
        // Override onMatch callback to forward to Dart stream
        JsUtilCompat.setProperty(callbacks, 'onMatch', (ultrasonicToken, distance, senderMetadata) {
          _ultrasonicMatchController.add(UltrasonicMatchEvent(
            ultrasonicToken: ultrasonicToken as String,
            distance: (distance as num).toDouble(),
            senderMetadata: senderMetadata as Map<String, dynamic>? ?? {},
            timestamp: DateTime.now(),
          ));
        });

        _log('Ultrasonic event listeners wired');
      }
    } catch (e) {
      _error('Failed to wire ultrasonic events: $e');
    }
  }

  /// Wire hand FSM → onHandGesture events
  void _wireHandGestureEvents() {
    _handEventSub?.cancel();
    
    // Create a subscription wrapper around the ValueNotifier listener
    VoidCallback listener = () {
      _handGestureController.add(HandGestureEvent(
        state: _handFsm.currentState,
        timestamp: DateTime.now(),
      ));
    };
    
    _handFsm.stateNotifier.addListener(listener);
    
    // Create a subscription that can be cancelled
    _handEventSub = _createSubscriptionFromCallback(() {
      _handFsm.stateNotifier.removeListener(listener);
    });

    _log('Hand gesture event listeners wired');
  }

  /// Helper to create a subscription from a callback
  StreamSubscription<void> _createSubscriptionFromCallback(VoidCallback onCancel) {
    final controller = StreamController<void>();
    return controller.stream.listen((_) {}, onCancel: onCancel);
  }

  /// Wire spatial transfer → onTransferProgress events
  void _wireTransferEvents() {
    _transferSub?.cancel();
    
    // Create a subscription wrapper around the ValueNotifier listener
    VoidCallback listener = () {
      _transferProgressController.add(TransferProgressEvent(
        phase: _spatialTransfer.status.phase,
        timestamp: DateTime.now(),
      ));
    };
    
    _spatialTransfer.statusNotifier.addListener(listener);
    
    // Create a subscription that can be cancelled
    _transferSub = _createSubscriptionFromCallback(() {
      _spatialTransfer.statusNotifier.removeListener(listener);
    });

    _log('Transfer progress event listeners wired');
  }

  /// Start discovery: ultrasonic receiver active, hand landmarks polling
  Future<void> startDiscovery() async {
    if (!_initialized) throw StateError('Bridge not initialized');

    if (kIsWeb) {
      try {
        final dynamic window = JsUtilCompat.getProperty(jsWindow, 'UltrasonicRadar');
        final metadata = {
          'userId': userId,
          'sessionId': sessionId,
          'mode': mode.toString(),
          'timestamp': DateTime.now().toIso8601String(),
        };

        if (mode == BridgeMode.sender) {
          // Sender: start broadcast + receiver (full duplex)
          JsUtilCompat.callMethod(window, 'startDiscovery', [sessionId, jsonEncode(metadata)]);
          _log('Ultrasonic discovery started (SENDER mode)');
        } else {
          // Receiver: start receiver only
          JsUtilCompat.callMethod(window, 'startReceiver', [sessionId]);
          _log('Ultrasonic discovery started (RECEIVER mode)');
        }
      } catch (e) {
        _error('Failed to start discovery: $e');
        rethrow;
      }
    }
  }

  /// Process hand landmarks from MediaPipe (call every camera frame)
  /// 
  /// Converts raw landmark coordinates to Landmark3D objects and updates the FSM.
  /// [landmarks] should be a list of [x, y, z] coordinate triplets for each hand joint.
  Future<void> processHandFrame(List<List<double>> landmarks) async {
    if (!_initialized) return;

    try {
      // Convert List<List<double>> to List<Landmark3D>
      final landmark3DList = [
        for (final coords in landmarks)
          if (coords.length >= 3)
            Landmark3D(x: coords[0], y: coords[1], z: coords[2]),
      ];

      // Update hand FSM state
      final newState = _handFsm.processFrame(landmark3DList);

      // If hand state changed to openHand and we're receiver, we can prepare
      // (Vision bridge auto-captures frames internally)
      if (newState == HandGestureState.openHand && mode == BridgeMode.receiver) {
        // Vision bridge operates independently; no explicit connection needed
      }
    } catch (e) {
      _error('Error processing hand frame: $e');
    }
  }

  /// Verify handshake: dual-layer (ultrasonic + biometric token + distance)
  Future<HandshakeVerificationResult> verifyHandshake({
    required String ultrasonicToken,
    required String biometricHash,
    required double distance,
    required String senderId,
    required String receiverId,
  }) async {
    if (!_initialized) throw StateError('Bridge not initialized');

    try {
      final url = Uri.parse(isProduction 
        ? '$_kApiBaseUrl$_kApiVerifyHandshake'
        : 'http://localhost:5000$_kApiVerifyHandshake'
      );

      final response = await http.post(
        url,
        headers: {
          'Content-Type': 'application/json',
          if (firebaseToken != null) 'Authorization': 'Bearer $firebaseToken',
        },
        body: jsonEncode({
          'ultrasonicToken': ultrasonicToken,
          'biometricHash': biometricHash,
          'distance': distance,
          'senderId': senderId,
          'receiverId': receiverId,
        }),
      ).timeout(const Duration(seconds: 10));

      if (response.statusCode != 200) {
        throw Exception('Handshake verification failed: ${response.statusCode}');
      }

      final data = jsonDecode(response.body) as Map<String, dynamic>;
      _log('Handshake verified: ${data['verified']}');

      return HandshakeVerificationResult.fromJson(data);
    } catch (e) {
      _error('Handshake verification error: $e');
      rethrow;
    }
  }

  /// Initiate sender transfer flow (hand close → grab → drag)
  Future<void> initiateSenderTransfer({
    required Uint8List payloadBytes,
    required String biometricHash,
  }) async {
    if (!_initialized) throw StateError('Bridge not initialized');

    try {
      await _spatialTransfer.initiateSenderFlow(
        sessionId: sessionId,
        payloadBytes: payloadBytes,
        biometricHash: biometricHash,
      );

      _log('Sender transfer initiated: sessionId=$sessionId');
    } catch (e) {
      _error('Failed to initiate sender transfer: $e');
      rethrow;
    }
  }

  /// Initiate receiver transfer flow (open hand → ready to drop)
  Future<void> initiateReceiverTransfer({
    required void Function(Uint8List, String) onTransferComplete,
  }) async {
    if (!_initialized) throw StateError('Bridge not initialized');

    try {
      await _spatialTransfer.initiateReceiverFlow(
        receiverId: userId,
        onTransferComplete: onTransferComplete,
      );

      _log('Receiver transfer initiated: userId=$userId');
    } catch (e) {
      _error('Failed to initiate receiver transfer: $e');
      rethrow;
    }
  }

  /// Get current hand state
  HandGestureState get currentHandState => _handFsm.currentState;

  /// Get current transfer phase
  TransferPhase? get currentTransferPhase => _spatialTransfer.status.phase;

  /// Disconnect and cleanup all subsystems
  Future<void> dispose() async {
    _ultrasonicSub?.cancel();
    _handEventSub?.cancel();
    _transferSub?.cancel();

    await _visionBridge.stop();
    await _ultrasonicMatchController.close();
    await _handGestureController.close();
    await _transferProgressController.close();
    await _revokedController.close();

    _initialized = false;
    _log('Bridge disposed');
  }

  void _log(String msg) => print('[FlutterBridge] $msg');
  void _error(String msg) => print('[FlutterBridge ERROR] $msg');
}

// ─────────────────────────────────────────────────────────────────────────────
// Event classes
// ─────────────────────────────────────────────────────────────────────────────

class UltrasonicMatchEvent {
  final String ultrasonicToken;
  final double distance;
  final Map<String, dynamic> senderMetadata;
  final DateTime timestamp;

  UltrasonicMatchEvent({
    required this.ultrasonicToken,
    required this.distance,
    required this.senderMetadata,
    required this.timestamp,
  });
}

class HandGestureEvent {
  final HandGestureState state;
  final DateTime timestamp;

  HandGestureEvent({
    required this.state,
    required this.timestamp,
  });
}

class TransferProgressEvent {
  final TransferPhase phase;
  final DateTime timestamp;

  TransferProgressEvent({
    required this.phase,
    required this.timestamp,
  });
}

class RevokeEvent {
  final String reason; // 'distance_exceeded', 'timeout', 'user_initiated'
  final DateTime timestamp;

  RevokeEvent({
    required this.reason,
    required this.timestamp,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Handshake verification result model
// ─────────────────────────────────────────────────────────────────────────────

class HandshakeVerificationResult {
  final bool verified;
  final bool ultrasonicMatch;
  final bool biometricMatch;
  final double distance;
  final String? sessionId;
  final String? peerId;
  final DateTime timestamp;

  HandshakeVerificationResult({
    required this.verified,
    required this.ultrasonicMatch,
    required this.biometricMatch,
    required this.distance,
    this.sessionId,
    this.peerId,
    required this.timestamp,
  });

  factory HandshakeVerificationResult.fromJson(Map<String, dynamic> json) {
    return HandshakeVerificationResult(
      verified: json['verified'] as bool,
      ultrasonicMatch: json['ultrasonicMatch'] as bool,
      biometricMatch: json['biometricMatch'] as bool,
      distance: (json['distance'] as num).toDouble(),
      sessionId: json['sessionId'] as String?,
      peerId: json['peerId'] as String?,
      timestamp: DateTime.parse(json['timestamp'] as String),
    );
  }
}
