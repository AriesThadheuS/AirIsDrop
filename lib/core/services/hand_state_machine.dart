// ignore_for_file: avoid_web_libraries_in_flutter

import 'dart:async';
import 'package:web/web.dart' as web;
import 'dart:math' as math;
import 'package:flutter/foundation.dart';
import '../js_interop_bridge.dart';

import '../../core/normalization.dart';
import 'fsm_synchronization.dart';

// ─────────────────────────────────────────────────────────────────────────────
// HandGestureState — FSM States for Grab-and-Drag Protocol
// ─────────────────────────────────────────────────────────────────────────────
enum HandGestureState {
  /// No hand detected in frame, or hand is in neutral position
  idle,

  /// Open hand detected (all finger ratios > 1.0) — ready to grab
  openHand,

  /// Closed fist detected (all finger ratios < 0.40) — grab initiated
  closedFist,

  /// Hand moving while grabbed — drag vector active
  dragVector,

  /// Grab has been revoked (distance >10m or peer lost) — requires re-grab
  revoked,
}

// ─────────────────────────────────────────────────────────────────────────────
// HandStateTransition — Events that trigger FSM state changes
// ─────────────────────────────────────────────────────────────────────────────
enum HandStateTransition {
  handLost,
  openHandDetected,
  fistClosed,
  dragStarted,
  grabRevoked,
  reset,
}

// ─────────────────────────────────────────────────────────────────────────────
// WristVector — 3D position + velocity for drag tracking
// ─────────────────────────────────────────────────────────────────────────────
class WristVector {
  final double x, y, z;
  final double vx, vy, vz; // velocity (units/second)
  final double speed;      // magnitude of velocity vector
  final DateTime timestamp;

  const WristVector({
    required this.x,
    required this.y,
    required this.z,
    this.vx = 0.0,
    this.vy = 0.0,
    this.vz = 0.0,
    this.speed = 0.0,
    required this.timestamp,
  });

  factory WristVector.fromLandmark(
    Landmark3D wrist, {
    WristVector? previous,
  }) {
    final now = DateTime.now();
    double vx = 0.0, vy = 0.0, vz = 0.0, speed = 0.0;

    if (previous != null) {
      final dt = now.difference(previous.timestamp).inMicroseconds / 1e6;
      if (dt > 0 && dt < 0.5) {
        // Compute velocity only if dt is reasonable (not first frame, not stale)
        vx = (wrist.x - previous.x) / dt;
        vy = (wrist.y - previous.y) / dt;
        vz = (wrist.z - previous.z) / dt;
        speed = math.sqrt(vx * vx + vy * vy + vz * vz);
      }
    }

    return WristVector(
      x: wrist.x,
      y: wrist.y,
      z: wrist.z,
      vx: vx,
      vy: vy,
      vz: vz,
      speed: speed,
      timestamp: now,
    );
  }

  @override
  String toString() =>
      'WristVector(x: ${x.toStringAsFixed(3)}, y: ${y.toStringAsFixed(3)}, '
      'z: ${z.toStringAsFixed(3)}, speed: ${speed.toStringAsFixed(2)} u/s)';
}

// ─────────────────────────────────────────────────────────────────────────────
// PeerProximity — Distance and signal data for an ultrasonic peer
// ─────────────────────────────────────────────────────────────────────────────
class PeerProximity {
  final String peerId;
  final double distance; // meters
  final double rtt;      // milliseconds
  final double signal;   // Goertzel magnitude (0.0-1.0)
  final DateTime lastSeen;

  const PeerProximity({
    required this.peerId,
    required this.distance,
    required this.rtt,
    required this.signal,
    required this.lastSeen,
  });

  bool get isInRange => distance <= 10.0;

  String get status {
    if (distance > 10.0) return 'OUT_OF_RANGE';
    if (distance > 7.0) return 'FAR';
    if (distance > 3.0) return 'MEDIUM';
    return 'CLOSE';
  }

  String get signalStrength {
    if (signal > 0.5) return 'STRONG';
    if (signal > 0.2) return 'MODERATE';
    return 'WEAK';
  }

  @override
  String toString() =>
      'PeerProximity($peerId: ${distance.toStringAsFixed(2)}m, '
      'RTT ${rtt.toStringAsFixed(1)}ms, $status, $signalStrength)';
}

// ─────────────────────────────────────────────────────────────────────────────
// HandStateMachine — Gesture FSM + Drag Vector Tracking + Distance Revocation
// ─────────────────────────────────────────────────────────────────────────────
/// State machine that processes hand landmarks and ultrasonic peer proximity
/// to implement the grab-and-drag spatial transfer protocol with automatic
/// distance-based revocation (earbud proximity model: >10m → REVOKED).
///
/// State Flow:
///   IDLE → OPEN_HAND (finger ratios > 1.0)
///   OPEN_HAND → CLOSED_FIST (finger ratios < 0.40, triggers grab event)
///   CLOSED_FIST → DRAG_VECTOR (wrist motion detected)
///   DRAG_VECTOR → REVOKED (peer distance >10m or peer lost)
///   REVOKED → IDLE (requires fresh open-hand → close-fist sequence to re-grab)
///
/// Usage:
///   final fsm = HandStateMachine();
///   fsm.stateNotifier.addListener(() {
///     print('State: ${fsm.currentState}');
///   });
///   fsm.processFrame(landmarks); // called at 15-60 fps
class HandStateMachine {
  HandStateMachine._internal();
  static final HandStateMachine _instance = HandStateMachine._internal();
  factory HandStateMachine() => _instance;

  // ── FSM State ──────────────────────────────────────────────────────────────
  HandGestureState _currentState = HandGestureState.idle;
  HandGestureState get currentState => _currentState;

  final ValueNotifier<HandGestureState> stateNotifier =
      ValueNotifier<HandGestureState>(HandGestureState.idle);

  // ── Wrist Tracking ─────────────────────────────────────────────────────────
  WristVector? _wristVector;
  WristVector? get wristVector => _wristVector;

  final ValueNotifier<WristVector?> wristNotifier =
      ValueNotifier<WristVector?>(null);

  // ── Peer Proximity Tracking ────────────────────────────────────────────────
  final Map<String, PeerProximity> _activePeers = {};
  Map<String, PeerProximity> get activePeers => Map.unmodifiable(_activePeers);

  final ValueNotifier<Map<String, PeerProximity>> peersNotifier =
      ValueNotifier<Map<String, PeerProximity>>({});

  // ── Ultrasonic Event Listeners ─────────────────────────────────────────────
  web.EventListener? _peerDiscoveredListener;
  web.EventListener? _distanceUpdateListener;
  web.EventListener? _grabRevokedListener;
  web.EventListener? _ackReceivedListener;

  // ── Grab State ─────────────────────────────────────────────────────────────
  String? _grabbedPeerId;
  String? get grabbedPeerId => _grabbedPeerId;

  DateTime? _grabTimestamp;
  DateTime? get grabTimestamp => _grabTimestamp;

  /// FIX #4: Synchronization service for mutex-protected transitions
  late final FsmSynchronizationService _syncService = FsmSynchronizationService();

  // ── Threshold Constants ────────────────────────────────────────────────────
  static const double _openHandThreshold = 1.0;   // all ratios > 1.0
  static const double _closedFistThreshold = 0.40; // all ratios < 0.40
  static const double _dragSpeedThreshold = 0.15;  // wrist speed > 0.15 u/s
  static const Duration _stateDebounce = Duration(milliseconds: 200);

  /// FIX #2: Async transition timeout (reduced from 5000ms to 800ms)
  /// If state transition hangs longer than this, trigger recovery
  static const Duration _maxAsyncTransitionTime = Duration(milliseconds: 800);

  DateTime? _lastTransitionTime;
  DateTime? _transitionStartTime;

  // ══════════════════════════════════════════════════════════════════════════
  // INITIALIZATION
  // ══════════════════════════════════════════════════════════════════════════

  void init() {
    if (!kIsWeb) return;
    _bindUltrasonicEvents();
  }

  void dispose() {
    if (!kIsWeb) return;
    _unbindUltrasonicEvents();
    _activePeers.clear();
    peersNotifier.value = {};
  }

  void _bindUltrasonicEvents() {
    // ultrasonicPeerDiscovered: { peerId, metadata, signal, timestamp }
    final void Function(web.Event) peerDiscoveredCallback = (web.Event event) {
      if (event is! web.CustomEvent) return;
      final detail = event.detail;
      final peerId = _safeStr(detail, 'peerId');
      final signal = _safeNum(detail, 'signal');
      if (peerId.isEmpty) return;

      debugPrint('[HandStateMachine] 🎯 Peer discovered: $peerId (signal: ${signal.toStringAsFixed(3)})');
    };
    _peerDiscoveredListener = peerDiscoveredCallback as dynamic;

    // ultrasonicDistanceUpdate: { peerId, distance, rtt, signal, status, timestamp }
    final void Function(web.Event) distanceUpdateCallback = (web.Event event) {
      if (event is! web.CustomEvent) return;
      final detail = event.detail;
      final peerId = _safeStr(detail, 'peerId');
      final distance = _safeNum(detail, 'distance');
      final rtt = _safeNum(detail, 'rtt');
      final signal = _safeNum(detail, 'signal');
      if (peerId.isEmpty) return;

      _activePeers[peerId] = PeerProximity(
        peerId: peerId,
        distance: distance,
        rtt: rtt,
        signal: signal,
        lastSeen: DateTime.now(),
      );
      peersNotifier.value = Map.from(_activePeers);

      debugPrint('[HandStateMachine] 📏 Distance update: ${_activePeers[peerId]}');

      // Auto-transition to REVOKED if grabbed peer goes out of range
      if (_grabbedPeerId == peerId &&
          (_currentState == HandGestureState.closedFist ||
              _currentState == HandGestureState.dragVector)) {
        if (distance > 10.0) {
          _transition(HandStateTransition.grabRevoked);
          debugPrint('[HandStateMachine] ❌ Grab revoked: $peerId exceeded 10m (${distance.toStringAsFixed(1)}m)');
        }
      }
    };
    _distanceUpdateListener = distanceUpdateCallback as dynamic;

    // ultrasonicGrabRevoked: { peerId, reason, lastDistance, timestamp }
    final void Function(web.Event) grabRevokedCallback = (web.Event event) {
      if (event is! web.CustomEvent) return;
      final detail = event.detail;
      final peerId = _safeStr(detail, 'peerId');
      final reason = _safeStr(detail, 'reason');
      final lastDistance = _safeNum(detail, 'lastDistance');

      _activePeers.remove(peerId);
      peersNotifier.value = Map.from(_activePeers);

      if (_grabbedPeerId == peerId) {
        _transition(HandStateTransition.grabRevoked);
        debugPrint('[HandStateMachine] ❌ GRAB REVOKED: $peerId ($reason, ${lastDistance.toStringAsFixed(1)}m)');
      }
    };
    _grabRevokedListener = grabRevokedCallback as dynamic;

    // ultrasonicAckReceived: { peerId, rtt, distance, signal, status, timestamp }
    final void Function(web.Event) ackReceivedCallback = (web.Event event) {
      if (event is! web.CustomEvent) return;
      final detail = event.detail;
      final peerId = _safeStr(detail, 'peerId');
      final distance = _safeNum(detail, 'distance');
      final rtt = _safeNum(detail, 'rtt');
      final signal = _safeNum(detail, 'signal');
      if (peerId.isEmpty) return;

      _activePeers[peerId] = PeerProximity(
        peerId: peerId,
        distance: distance,
        rtt: rtt,
        signal: signal,
        lastSeen: DateTime.now(),
      );
      peersNotifier.value = Map.from(_activePeers);

      debugPrint('[HandStateMachine] ✅ ACK received: ${_activePeers[peerId]}');
    };
    _ackReceivedListener = ackReceivedCallback as dynamic;

    web.window.addEventListener('ultrasonicPeerDiscovered', _peerDiscoveredListener!);
    web.window.addEventListener('ultrasonicDistanceUpdate', _distanceUpdateListener!);
    web.window.addEventListener('ultrasonicGrabRevoked', _grabRevokedListener!);
    web.window.addEventListener('ultrasonicAckReceived', _ackReceivedListener!);

    debugPrint('[HandStateMachine] ✅ Ultrasonic event listeners bound');
  }

  void _unbindUltrasonicEvents() {
    if (_peerDiscoveredListener != null) {
      web.window.removeEventListener('ultrasonicPeerDiscovered', _peerDiscoveredListener!);
    }
    if (_distanceUpdateListener != null) {
      web.window.removeEventListener('ultrasonicDistanceUpdate', _distanceUpdateListener!);
    }
    if (_grabRevokedListener != null) {
      web.window.removeEventListener('ultrasonicGrabRevoked', _grabRevokedListener!);
    }
    if (_ackReceivedListener != null) {
      web.window.removeEventListener('ultrasonicAckReceived', _ackReceivedListener!);
    }
    debugPrint('[HandStateMachine] 🧹 Ultrasonic event listeners unbound');
  }

  // ══════════════════════════════════════════════════════════════════════════
  // FRAME PROCESSING — Called at 15-60 FPS
  // ══════════════════════════════════════════════════════════════════════════

  /// Process a single frame of hand landmarks from MediaPipe or Python backend.
  /// Updates wrist position, velocity vector, and triggers FSM state transitions.
  /// 
  /// FIX #2: Checks for low-light conditions and prevents FSM freeze.
  /// If brightness too low or blur detected, emits non-blocking alert instead
  /// of locking FSM state transitions.
  void processFrame(List<Landmark3D> landmarks, {
    double? brightness,
    double? laplacianVariance,
  }) {
    if (landmarks.isEmpty || landmarks.length < 21) {
      _onHandLost();
      return;
    }

    final wrist = landmarks[0];
    _wristVector = WristVector.fromLandmark(wrist, previous: _wristVector);
    wristNotifier.value = _wristVector;

    // Compute finger extension ratios (same logic as BiometricVisionEngine)
    final ratios = _computeFingerRatios(landmarks);
    if (ratios == null) {
      _onHandLost();
      return;
    }

    final isOpenHand = _isOpenHand(ratios);
    final isClosedFist = _isClosedFist(ratios);
    final isDragging = _wristVector!.speed > _dragSpeedThreshold;

    // FIX #2: Check for low-light conditions but DO NOT freeze FSM
    if ((brightness != null && brightness < 15.0) || 
        (laplacianVariance != null && laplacianVariance < 100.0)) {
      debugPrint(
        '[HandStateMachine] ⚠️ Low-light/blur detected (brightness: ${brightness?.toStringAsFixed(1)}%, '
        'laplacian: ${laplacianVariance?.toStringAsFixed(1)}). FSM continues active.',
      );
      // Emit non-blocking alert but continue FSM processing
      // UI layer will display alert via VisionQualityAnalyzer
    }

    // FSM state transitions
    switch (_currentState) {
      case HandGestureState.idle:
        if (isOpenHand) {
          _transition(HandStateTransition.openHandDetected);
        }
        break;

      case HandGestureState.openHand:
        if (isClosedFist) {
          _transition(HandStateTransition.fistClosed);
          _onGrabInitiated();
        } else if (!isOpenHand) {
          _transition(HandStateTransition.handLost);
        }
        break;

      case HandGestureState.closedFist:
        if (isDragging) {
          _transition(HandStateTransition.dragStarted);
        } else if (isOpenHand) {
          // User re-opened hand without dragging — cancel grab
          _transition(HandStateTransition.reset);
        }
        break;

      case HandGestureState.dragVector:
        if (isOpenHand) {
          // User released the drag (opened hand) — transition back to ready
          _transition(HandStateTransition.reset);
        }
        // Distance revocation is handled by ultrasonic event listeners
        break;

      case HandGestureState.revoked:
        // Requires fresh open-hand → close-fist sequence to re-grab
        if (isOpenHand) {
          _transition(HandStateTransition.openHandDetected);
        }
        break;
    }
  }

  void _onHandLost() {
    _wristVector = null;
    wristNotifier.value = null;
    if (_currentState != HandGestureState.idle &&
        _currentState != HandGestureState.revoked) {
      _transition(HandStateTransition.handLost);
    }
  }

  void _onGrabInitiated() {
    _grabTimestamp = DateTime.now();
    // Pick the closest peer if multiple are in range
    if (_activePeers.isNotEmpty) {
      final closest = _activePeers.values
          .where((p) => p.isInRange)
          .reduce((a, b) => a.distance < b.distance ? a : b);
      _grabbedPeerId = closest.peerId;
      debugPrint('[HandStateMachine] 🤏 Grab initiated: $_grabbedPeerId (${closest.distance.toStringAsFixed(2)}m)');
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  // FSM TRANSITIONS
  // ══════════════════════════════════════════════════════════════════════════

  void _transition(HandStateTransition event) {
    final now = DateTime.now();
    if (_lastTransitionTime != null &&
        now.difference(_lastTransitionTime!) < _stateDebounce) {
      return; // debounce rapid state changes
    }

    // FIX #4: Execute transition atomically with mutex protection
    // Detect and recover from deadlock if transition exceeds 800ms
    _syncService.executeAtomicTransition(
      transitionName: '${_currentState.name}→${event.name}',
      transition: () async {
        // Check for hung async state transitions (>800ms) and trigger recovery
        if (_transitionStartTime != null) {
          final elapsed = now.difference(_transitionStartTime!);
          if (elapsed > _maxAsyncTransitionTime) {
            debugPrint(
              '[HandStateMachine] ⚠️ ASYNC TRANSITION HUNG (${elapsed.inMilliseconds}ms > ${_maxAsyncTransitionTime.inMilliseconds}ms). '
              'Soft reset to IDLE_STAGED.',
            );
            _currentState = HandGestureState.idle;
            stateNotifier.value = HandGestureState.idle;
            _grabbedPeerId = null;
            _transitionStartTime = null;
            _lastTransitionTime = now;
            return null;
          }
        }

        _transitionStartTime = now;

        final oldState = _currentState;
        HandGestureState? newState;

        switch (event) {
          case HandStateTransition.handLost:
            newState = HandGestureState.idle;
            _grabbedPeerId = null;
            break;

          case HandStateTransition.openHandDetected:
            if (oldState == HandGestureState.idle ||
                oldState == HandGestureState.revoked) {
              newState = HandGestureState.openHand;
            }
            break;

          case HandStateTransition.fistClosed:
            if (oldState == HandGestureState.openHand) {
              newState = HandGestureState.closedFist;
            }
            break;

          case HandStateTransition.dragStarted:
            if (oldState == HandGestureState.closedFist) {
              newState = HandGestureState.dragVector;
            }
            break;

          case HandStateTransition.grabRevoked:
            if (oldState == HandGestureState.closedFist ||
                oldState == HandGestureState.dragVector) {
              newState = HandGestureState.revoked;
              _grabbedPeerId = null;
            }
            break;

          case HandStateTransition.reset:
            newState = HandGestureState.idle;
            _grabbedPeerId = null;
            break;
        }

        if (newState != null && newState != oldState) {
          _currentState = newState;
          stateNotifier.value = newState;
          _lastTransitionTime = now;
          _transitionStartTime = null;
          debugPrint('[HandStateMachine] FSM: $oldState → $newState (${event.name})');
        }

        return null;
      },
      onSoftReset: () {
        debugPrint('[HandStateMachine] 🔧 Soft reset triggered by recovery handler');
        _currentState = HandGestureState.idle;
        stateNotifier.value = HandGestureState.idle;
        _grabbedPeerId = null;
        _transitionStartTime = null;
      },
      onHardReset: () {
        debugPrint('[HandStateMachine] 🔨 Hard reset triggered by recovery handler');
        _currentState = HandGestureState.idle;
        stateNotifier.value = HandGestureState.idle;
        _grabbedPeerId = null;
        _wristVector = null;
        wristNotifier.value = null;
        _activePeers.clear();
        peersNotifier.value = {};
        _transitionStartTime = null;
      },
    );
  }

  // ══════════════════════════════════════════════════════════════════════════
  // FINGER RATIO COMPUTATION
  // ══════════════════════════════════════════════════════════════════════════

  Map<String, double>? _computeFingerRatios(List<Landmark3D> landmarks) {
    if (landmarks.length < 21) return null;

    final wrist = landmarks[0];
    final middleMcp = landmarks[9];

    final dx = middleMcp.x - wrist.x;
    final dy = middleMcp.y - wrist.y;
    final dz = middleMcp.z - wrist.z;
    final dPalm = math.sqrt(dx * dx + dy * dy + dz * dz);

    if (dPalm < 0.05) return null; // hand too far or low resolution

    double _dist3D(Landmark3D a, Landmark3D b) {
      final dx = b.x - a.x;
      final dy = b.y - a.y;
      final dz = b.z - a.z;
      return math.sqrt(dx * dx + dy * dy + dz * dz);
    }

    return {
      'thumb': _dist3D(wrist, landmarks[4]) / dPalm,
      'index': _dist3D(wrist, landmarks[8]) / dPalm,
      'middle': _dist3D(wrist, landmarks[12]) / dPalm,
      'ring': _dist3D(wrist, landmarks[16]) / dPalm,
      'pinky': _dist3D(wrist, landmarks[20]) / dPalm,
    };
  }

  bool _isOpenHand(Map<String, double> ratios) {
    return ratios['thumb']! > _openHandThreshold &&
        ratios['index']! > _openHandThreshold &&
        ratios['middle']! > _openHandThreshold &&
        ratios['ring']! > _openHandThreshold &&
        ratios['pinky']! > _openHandThreshold;
  }

  bool _isClosedFist(Map<String, double> ratios) {
    return ratios['thumb']! < _closedFistThreshold &&
        ratios['index']! < _closedFistThreshold &&
        ratios['middle']! < _closedFistThreshold &&
        ratios['ring']! < _closedFistThreshold &&
        ratios['pinky']! < _closedFistThreshold;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PUBLIC API
  // ══════════════════════════════════════════════════════════════════════════

  /// Manually reset the FSM to idle state (useful for testing or error recovery)
  void reset() {
    _transition(HandStateTransition.reset);
    _wristVector = null;
    wristNotifier.value = null;
    _grabbedPeerId = null;
    _grabTimestamp = null;
  }

  /// Get the currently grabbed peer's proximity data (null if not grabbed)
  PeerProximity? get grabbedPeer {
    return _grabbedPeerId != null ? _activePeers[_grabbedPeerId] : null;
  }

  /// Check if a specific peer is currently in range (<10m)
  bool isPeerInRange(String peerId) {
    final peer = _activePeers[peerId];
    return peer != null && peer.isInRange;
  }

  /// Get all peers currently in range (<10m)
  List<PeerProximity> get peersInRange {
    return _activePeers.values.where((p) => p.isInRange).toList();
  }

  // ══════════════════════════════════════════════════════════════════════════
  // JS INTEROP HELPERS
  // ══════════════════════════════════════════════════════════════════════════

  static String _safeStr(dynamic obj, String key) {
    if (!kIsWeb) return '';
    try {
      final v = JsUtilCompat.getProperty<dynamic>(obj, key);
      return v?.toString() ?? '';
    } catch (_) {
      return '';
    }
  }

  static double _safeNum(dynamic obj, String key) {
    if (!kIsWeb) return 0.0;
    try {
      final v = JsUtilCompat.getProperty<dynamic>(obj, key);
      if (v is num) return v.toDouble();
      if (v is String) return double.tryParse(v) ?? 0.0;
      return 0.0;
    } catch (_) {
      return 0.0;
    }
  }
}
