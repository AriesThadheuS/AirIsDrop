# Flutter Bridge Integration Guide

## Overview

This guide shows how to integrate the `FlutterBridgeInit` with sender and receiver screens to enable the complete ultrasonic spatial transfer system.

## Quick Start

### Sender Screen Integration

```dart
import 'package:firebase_auth/firebase_auth.dart';
import '../../core/services/flutter_bridge_init.dart';

class _SenderScreenState extends State<SenderScreen> {
  // ... existing code ...
  
  late FlutterBridgeInit _bridge;
  StreamSubscription? _ultrasonicSub;

  @override
  void initState() {
    super.initState();
    _initializeBridge();
    WidgetsBinding.instance.addObserver(this);
  }

  /// Initialize the ultrasonic spatial transfer bridge
  Future<void> _initializeBridge() async {
    try {
      final user = FirebaseAuth.instance.currentUser;
      if (user == null) {
        _showError('Not authenticated');
        return;
      }

      final token = await user.getIdToken();
      
      // Initialize bridge with sender mode
      _bridge = await FlutterBridgeInit.initialize(
        mode: BridgeMode.sender,
        userId: user.uid,
        sessionId: _sessionId!, // set after file staging
        firebaseToken: token,
        isProduction: true,
      );

      // Listen for ultrasonic matches (peer detected within 0-10m)
      _ultrasonicSub = _bridge.onUltrasonicMatch.listen((event) {
        _log('Ultrasonic match: distance=${event.distance}m');
        _showUltrasonicMatchNotification(event);
      });

      // Listen for hand gesture changes
      _bridge.onHandGesture.listen((event) {
        _log('Hand state: ${event.state}');
      });

      // Listen for transfer progress
      _bridge.onTransferProgress.listen((event) {
        _log('Transfer phase: ${event.phase}');
        _updateTransferUI(event.phase);
      });

      // Listen for revocation (distance >10m or timeout)
      _bridge.onRevoked.listen((event) {
        _showRevocationAlert('Transfer revoked: ${event.reason}');
      });

      _log('Bridge initialized (SENDER mode)');
    } catch (e) {
      _error('Bridge initialization failed: $e');
    }
  }

  /// Start ultrasonic discovery (receiver active, waiting for peer)
  Future<void> _startUltrasonicDiscovery() async {
    try {
      await _bridge.startDiscovery();
      _log('Ultrasonic discovery started');
    } catch (e) {
      _error('Discovery failed: $e');
    }
  }

  /// Process camera landmarks every frame (call from MediaPipe callback)
  Future<void> _onMediaPipeFrame(List<List<double>> landmarks) async {
    try {
      // Update hand state machine + biometric frame
      await _bridge.processHandFrame(landmarks);
      
      // Get current hand state for UI updates
      final state = _bridge.currentHandState;
      setState(() {
        _currentHandState = state;
      });
    } catch (e) {
      _error('Frame processing failed: $e');
    }
  }

  /// Trigger when user closes hand into fist (grab gesture)
  Future<void> _onHandGrabbedFile() async {
    try {
      // Verify handshake: ultrasonic token + biometric hash + distance
      final result = await _bridge.verifyHandshake(
        ultrasonicToken: _lastUltrasonicToken,
        biometricHash: _computedBiometricHash,
        distance: _detectedDistance,
        senderId: FirebaseAuth.instance.currentUser!.uid,
        receiverId: _detectedReceiverUid,
      );

      if (!result.verified) {
        _showError('Handshake failed: ultrasonic=${result.ultrasonicMatch}, '
            'biometric=${result.biometricMatch}');
        return;
      }

      _log('Handshake verified ✓');
      
      // Initiate sender transfer flow
      await _bridge.initiateSenderTransfer(
        payloadBytes: _pickedFileBytes!,
        biometricHash: _computedBiometricHash,
      );

      _showSuccess('File transfer initiated');
    } catch (e) {
      _error('Transfer initiation failed: $e');
    }
  }

  @override
  void dispose() {
    _ultrasonicSub?.cancel();
    _bridge.dispose();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  void _log(String msg) => print('[Sender] $msg');
  void _error(String msg) => print('[Sender ERROR] $msg');
  void _showError(String msg) => ScaffoldMessenger.of(context)
      .showSnackBar(SnackBar(content: Text('Error: $msg')));
  void _showSuccess(String msg) => ScaffoldMessenger.of(context)
      .showSnackBar(SnackBar(content: Text(msg)));
}
```

### Receiver Screen Integration

```dart
import 'package:firebase_auth/firebase_auth.dart';
import '../../core/services/flutter_bridge_init.dart';

class _ReceiverScreenState extends State<ReceiverScreen> {
  // ... existing code ...
  
  late FlutterBridgeInit _bridge;
  StreamSubscription? _ultrasonicSub;
  StreamSubscription? _revokeSub;

  @override
  void initState() {
    super.initState();
    _initializeBridge();
    WidgetsBinding.instance.addObserver(this);
  }

  /// Initialize the ultrasonic spatial transfer bridge
  Future<void> _initializeBridge() async {
    try {
      final user = FirebaseAuth.instance.currentUser;
      if (user == null) {
        _showError('Not authenticated');
        return;
      }

      final token = await user.getIdToken();
      
      // Generate session ID for this receiver session
      final sessionId = 'rcv_${DateTime.now().millisecondsSinceEpoch}';
      
      // Initialize bridge with receiver mode
      _bridge = await FlutterBridgeInit.initialize(
        mode: BridgeMode.receiver,
        userId: user.uid,
        sessionId: sessionId,
        firebaseToken: token,
        isProduction: true,
      );

      // Listen for ultrasonic matches (sender detected within 0-10m)
      _ultrasonicSub = _bridge.onUltrasonicMatch.listen((event) {
        _log('Peer detected: distance=${event.distance}m, '
            'sender=${event.senderMetadata['userId']}');
        _animateIncomingPayload(event);
      });

      // Listen for hand gesture changes (open palm → ready to drop)
      _bridge.onHandGesture.listen((event) {
        if (event.state == HandState.openHand) {
          _log('Open hand detected → ready to receive');
          _showReadyToReceiveIndicator();
        }
      });

      // Listen for transfer progress
      _bridge.onTransferProgress.listen((event) {
        _log('Transfer phase: ${event.phase}');
        _updateTransferUI(event.phase);
      });

      // Listen for revocation (distance >10m or timeout)
      _revokeSub = _bridge.onRevoked.listen((event) {
        _showRevocationAlert('Transfer revoked: ${event.reason}');
        _resetToScanning();
      });

      _log('Bridge initialized (RECEIVER mode)');
    } catch (e) {
      _error('Bridge initialization failed: $e');
    }
  }

  /// Start ultrasonic discovery (receiver waiting for peer)
  Future<void> _startUltrasonicDiscovery() async {
    try {
      await _bridge.startDiscovery();
      _log('Ultrasonic discovery started');
      setState(() => _phase = _ReceiverPhase.scanning);
    } catch (e) {
      _error('Discovery failed: $e');
    }
  }

  /// Process camera landmarks every frame
  Future<void> _onMediaPipeFrame(List<List<double>> landmarks) async {
    try {
      // Update hand state machine + biometric frame (sends to Python backend)
      await _bridge.processHandFrame(landmarks);
      
      // Get current hand state for UI updates
      final state = _bridge.currentHandState;
      setState(() {
        _currentHandState = state;
      });
    } catch (e) {
      _error('Frame processing failed: $e');
    }
  }

  /// Handle incoming ultrasonic match + animate payload
  void _animateIncomingPayload(UltrasonicMatchEvent event) {
    setState(() {
      _phase = _ReceiverPhase.incoming;
      _detectedSenderName = event.senderMetadata['userName'] ?? 'Unknown';
      _incomingFileName = event.senderMetadata['fileName'] ?? 'File';
    });

    // Animate payload slide-in from random edge
    _entryAnim.forward();

    // Show proximity HUD
    _showProximityHUD(event.distance);
  }

  /// Trigger when user opens hand (ready to drop gesture)
  Future<void> _onOpenHandDetected() async {
    try {
      setState(() => _phase = _ReceiverPhase.readyToDrop);
      
      // Initiate receiver transfer flow (connect to sender)
      await _bridge.initiateReceiverTransfer(
        onTransferComplete: (Uint8List payload) {
          _log('Transfer complete! Payload size: ${payload.length} bytes');
          _showSuccess('File received ✓');
          _saveReceivedFile(payload);
        },
      );

      _log('Receiver transfer flow initiated');
    } catch (e) {
      _error('Transfer initiation failed: $e');
    }
  }

  /// Save received file to browser storage (IndexedDB)
  Future<void> _saveReceivedFile(Uint8List payload) async {
    try {
      // TODO: Integrate with IndexedDB helper
      // await _indexedDbHelper.storeFile(_incomingFileName, payload);
      _log('File saved: $_incomingFileName');
      
      setState(() => _phase = _ReceiverPhase.complete);
      
      // Auto-reset after 4 seconds
      Future.delayed(const Duration(seconds: 4), () {
        _resetToScanning();
      });
    } catch (e) {
      _error('Failed to save file: $e');
    }
  }

  void _resetToScanning() {
    setState(() {
      _phase = _ReceiverPhase.scanning;
      _detectedSenderName = null;
      _incomingFileName = null;
    });
    _startUltrasonicDiscovery();
  }

  void _showProximityHUD(double distance) {
    // TODO: Implement proximity HUD widget
    _log('Proximity: ${distance.toStringAsFixed(2)}m');
  }

  void _showReadyToReceiveIndicator() {
    // TODO: Implement ready indicator
    _log('Ready to receive');
  }

  @override
  void dispose() {
    _ultrasonicSub?.cancel();
    _revokeSub?.cancel();
    _bridge.dispose();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  void _log(String msg) => print('[Receiver] $msg');
  void _error(String msg) => print('[Receiver ERROR] $msg');
  void _showError(String msg) => ScaffoldMessenger.of(context)
      .showSnackBar(SnackBar(content: Text('Error: $msg')));
  void _showSuccess(String msg) => ScaffoldMessenger.of(context)
      .showSnackBar(SnackBar(content: Text(msg)));
  void _showRevocationAlert(String msg) => showDialog(
    context: context,
    builder: (ctx) => AlertDialog(
      title: const Text('Transfer Revoked'),
      content: Text(msg),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('OK'))],
    ),
  );
}
```

## Integration Checklist

- [ ] Import `FlutterBridgeInit` in both sender/receiver screens
- [ ] Call `_initializeBridge()` in `initState()` (after Firebase auth check)
- [ ] Wire ultrasonic event listeners in bridge init
- [ ] Call `_bridge.startDiscovery()` when screen becomes visible
- [ ] Call `_bridge.processHandFrame(landmarks)` from MediaPipe callback every frame
- [ ] Call `_bridge.verifyHandshake()` when hand grab gesture detected
- [ ] Call `_bridge.initiateSenderTransfer()` or `_bridge.initiateReceiverTransfer()` based on mode
- [ ] Clean up subscriptions in `dispose()`
- [ ] Test end-to-end across 2 browsers (sender + receiver)

## Event Streams

The bridge provides 4 public event streams:

### `onUltrasonicMatch`
Fired when FSK token matches and distance is within 0-10m.
```dart
_bridge.onUltrasonicMatch.listen((event) {
  print('Peer: ${event.senderMetadata['userName']}, distance: ${event.distance}m');
});
```

### `onHandGesture`
Fired when hand state changes (idle→openHand→closedFist→dragVector→revoked).
```dart
_bridge.onHandGesture.listen((event) {
  print('Hand state: ${event.state}');
});
```

### `onTransferProgress`
Fired when transfer phase changes (pending→verifying→streaming→complete).
```dart
_bridge.onTransferProgress.listen((event) {
  print('Phase: ${event.phase}');
});
```

### `onRevoked`
Fired when transfer is revoked (distance >10m, timeout, user gesture).
```dart
_bridge.onRevoked.listen((event) {
  print('Revoked: ${event.reason}');
});
```

## State Properties

Access current state without streams:

```dart
// Current hand gesture state
HandState state = _bridge.currentHandState;

// Current transfer phase
TransferPhase? phase = _bridge.currentTransferPhase;
```

## Error Handling

All async methods throw exceptions on failure. Wrap calls in try-catch:

```dart
try {
  await _bridge.verifyHandshake(
    ultrasonicToken: token,
    biometricHash: hash,
    distance: distance,
    senderId: senderId,
    receiverId: receiverId,
  );
} on SocketException catch (e) {
  _showError('Network error: $e');
} catch (e) {
  _showError('Handshake failed: $e');
}
```

## Cleanup

Always call `dispose()` when screen is destroyed:

```dart
@override
void dispose() {
  _bridge.dispose();
  super.dispose();
}
```

This stops all event listeners, closes WebSocket connections, and stops the ultrasonic receiver.

## Testing End-to-End

### Scenario 1: Sender → Receiver (0-10m)

1. **Sender**: Open file, close fist (grab gesture)
2. **Receiver**: Wait for ultrasonic match notification
3. **Both**: Hand landmarks sent to Python vision backend
4. **Receiver**: Open palm when ready
5. **Both**: File transfer starts
6. **Receiver**: Payload received, saved to IndexedDB

### Scenario 2: Distance Revocation (>10m)

1. **Sender**: Open file, close fist
2. **Receiver**: Ultrasonic match detected
3. **Sender**: Walk >10m away
4. **Both**: Distance exceeds 10m → `ultrasonicGrabRevoked` event fired
5. **Both**: Transfer revoked, reset to idle state

### Scenario 3: Handshake Failure (biometric mismatch)

1. **Sender**: Open file, close fist
2. **Receiver**: Ultrasonic match detected
3. **Sender**: `verifyHandshake()` called, biometric hash mismatch
4. **Both**: Handshake failed → alert shown
5. **Both**: Reset to idle, retry with fresh gesture

## Deployment Notes

- Set `isProduction: true` for api.airisdrop.com endpoints
- Set `isProduction: false` for localhost:5000 (dev/testing)
- WebSocket URL: `wss://api.airisdrop.com/ws/spatial-stream/{clientId}`
- Express verify endpoint: `https://api.airisdrop.com/api/verify-handshake`
- Python FastAPI backend: `uvicorn backend.main:app --host 0.0.0.0 --port 8001`

## Troubleshooting

### "UltrasonicRadar not defined"
- Ensure `web/ultrasonic_engine.js` is built and deployed
- Check browser console for script load errors
- Verify CORS headers if loading from CDN

### "Handshake verification failed: 400"
- Check that `ultrasonicToken`, `biometricHash`, `distance` are not undefined
- Verify distance is 0-10m
- Ensure senderId/receiverId match session in database

### "WebSocket connection refused"
- Verify Python FastAPI backend is running: `uvicorn backend.main:app --port 8001`
- Check nginx proxy config at `/ws/spatial-stream/` location
- Verify WS port 443 (WSS) is open in firewall

### "Hand landmarks not updating"
- Ensure MediaPipe camera permissions granted
- Check that `processHandFrame()` is called every frame from camera callback
- Verify landmarks array format: `List<List<double>>` with 21 landmarks per hand
