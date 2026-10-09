// ─────────────────────────────────────────────────────────────────────────────
// AirIsDrop — Sprint 4: Offline Transfer Engine
// BLE (Bluetooth Low Energy) & Wi-Fi Direct Native Abstraction Interface
//
// Architecture:
//   OfflineTransferService  (abstract factory — selects BLE or Wi-Fi Direct)
//     ├── BleTransferService    (flutter_reactive_ble)
//     └── WifiDirectTransferService (nearby_connections / WiFi Aware)
//
// Design Principles:
//   1. Platform-agnostic via abstract `OfflinePeerDiscovery` interface
//   2. Automatic fallback: Wi-Fi Direct → BLE → error
//   3. Chunked transfer with 512-byte BLE MTU fragmentation
//   4. E2EE: All transferred payloads encrypted with AES-GCM-256 (same as
//      online mode) — key derived from biometric handshake
//   5. Sentry + Prometheus metrics emitted for every discovery/transfer event
// ─────────────────────────────────────────────────────────────────────────────

library airisdrop_offline_transfer;

import 'dart:async';
import 'dart:typed_data';
import 'package:flutter/foundation.dart';

// ─────────────────────────────────────────────────────────────────────────────
// DATA MODELS
// ─────────────────────────────────────────────────────────────────────────────

/// Discovered peer device (BLE or Wi-Fi Direct)
class OfflinePeer {
  final String id;
  final String displayName;
  final OfflineProtocol protocol;
  final int? rssi;       // BLE: signal strength in dBm (null for Wi-Fi Direct)
  final bool isAirIsDrop; // true if peer is running AirIsDrop

  const OfflinePeer({
    required this.id,
    required this.displayName,
    required this.protocol,
    this.rssi,
    this.isAirIsDrop = false,
  });

  @override
  String toString() =>
      'OfflinePeer(id: $id, name: $displayName, protocol: ${protocol.name}, rssi: $rssi)';
}

/// Transfer channel protocol in use
enum OfflineProtocol {
  ble,        // Bluetooth Low Energy (BT 4.0+, up to ~40KB/s)
  wifiDirect, // Wi-Fi Direct / P2P (~50MB/s theoretical)
  unknown,
}

/// State machine for an offline transfer session
enum OfflineTransferState {
  idle,
  discovering,
  connecting,
  negotiating,   // key exchange + session setup
  transferring,
  verifying,     // SHA-256 checksum verification
  completed,
  failed,
  cancelled,
}

/// A transfer progress event emitted during chunked file transfer
class OfflineTransferProgress {
  final String sessionId;
  final int bytesTransferred;
  final int totalBytes;
  final OfflineTransferState state;
  final String? errorMessage;

  const OfflineTransferProgress({
    required this.sessionId,
    required this.bytesTransferred,
    required this.totalBytes,
    required this.state,
    this.errorMessage,
  });

  double get progressFraction =>
      totalBytes > 0 ? bytesTransferred / totalBytes : 0.0;

  int get progressPercent => (progressFraction * 100).round();
}

/// Offline session metadata (mirrors online EphemeralSession)
class OfflineSession {
  final String sessionId;
  final OfflinePeer peer;
  final OfflineProtocol protocol;
  final DateTime createdAt;
  final Duration ttl;

  const OfflineSession({
    required this.sessionId,
    required this.peer,
    required this.protocol,
    required this.createdAt,
    this.ttl = const Duration(minutes: 5),
  });

  bool get isExpired => DateTime.now().isAfter(createdAt.add(ttl));
}

// ─────────────────────────────────────────────────────────────────────────────
// ABSTRACT INTERFACE: OfflinePeerDiscovery
//
// Implemented by:
//   BleDiscoveryService     — uses flutter_reactive_ble
//   WifiDirectDiscoveryService — uses nearby_connections pkg or platform channel
// ─────────────────────────────────────────────────────────────────────────────

abstract class OfflinePeerDiscovery {
  /// Whether this transport is available on the current device/platform.
  Future<bool> isAvailable();

  /// Request necessary OS permissions (BLE scan, location, nearby).
  /// Returns true if all permissions granted.
  Future<bool> requestPermissions();

  /// Stream of discovered [OfflinePeer]s.
  /// Emits as peers are found and removed from range.
  Stream<List<OfflinePeer>> discoverPeers({Duration timeout = const Duration(seconds: 30)});

  /// Stop active peer discovery scan.
  Future<void> stopDiscovery();

  /// Connect to a specific [OfflinePeer] and return a transfer session.
  /// Throws [OfflineTransferException] on connection failure.
  Future<OfflineSession> connectToPeer(OfflinePeer peer);

  /// Disconnect from an active session.
  Future<void> disconnect(OfflineSession session);

  /// Dispose resources (close BLE callbacks, Wi-Fi Direct listeners).
  Future<void> dispose();
}

// ─────────────────────────────────────────────────────────────────────────────
// ABSTRACT INTERFACE: OfflineTransferChannel
//
// Implemented by:
//   BleTransferChannel       — chunked GATT write (512-byte MTU)
//   WifiDirectTransferChannel — TCP socket over P2P network
// ─────────────────────────────────────────────────────────────────────────────

abstract class OfflineTransferChannel {
  /// Send an encrypted payload across the transfer channel.
  /// [data] is already AES-GCM-256 encrypted by the caller.
  /// Returns a stream of [OfflineTransferProgress].
  Stream<OfflineTransferProgress> sendPayload({
    required String sessionId,
    required Uint8List data,
    required String fileName,
    required String mimeType,
  });

  /// Receive an incoming payload from the paired peer.
  Stream<OfflineTransferProgress> receivePayload({required String sessionId});

  /// Read the fully received payload bytes after transfer completes.
  Future<Uint8List?> getReceivedBytes(String sessionId);

  /// Cancel an in-progress transfer.
  Future<void> cancelTransfer(String sessionId);

  /// Maximum single-chunk size in bytes for this transport.
  int get mtuBytes;

  /// Dispose resources.
  Future<void> dispose();
}

// ─────────────────────────────────────────────────────────────────────────────
// STUB IMPLEMENTATION: BleDiscoveryService
// ─────────────────────────────────────────────────────────────────────────────

/// BLE peer discovery using flutter_reactive_ble.
///
/// Service UUID: AirIsDrop BLE Service = "6E400001-B5A3-F393-E0A9-E50E24DCCA9E"
/// (Nordic UART Service UUID — widely supported across iOS and Android)
///
/// To activate:
///   1. Add flutter_reactive_ble: ^5.3.2 to pubspec.yaml
///   2. Add permissions to AndroidManifest.xml + Info.plist (see docs below)
///   3. Replace all TODO stubs with flutter_reactive_ble API calls
class BleDiscoveryService implements OfflinePeerDiscovery {
  // Nordic UART Service UUID (used as AirIsDrop BLE service identifier)
  static const String kAirIsDropServiceUuid = '6E400001-B5A3-F393-E0A9-E50E24DCCA9E';
  // Characteristic UUID for file transfer data
  static const String kTransferCharacteristicUuid = '6E400002-B5A3-F393-E0A9-E50E24DCCA9E';
  // Characteristic UUID for handshake/session negotiation
  static const String kHandshakeCharacteristicUuid = '6E400003-B5A3-F393-E0A9-E50E24DCCA9E';

  /// Minimum acceptable RSSI to attempt connection (-80 dBm = ~10m range)
  static const int kMinRssiThreshold = -80;

  StreamController<List<OfflinePeer>>? _discoveryController;
  final List<OfflinePeer> _peers = [];

  @override
  Future<bool> isAvailable() async {
    // TODO: check via flutter_reactive_ble: FlutterReactiveBle().status
    // Returns true if BleStatus.ready (BT on, permissions granted)
    if (kIsWeb) return false; // BLE not available on web
    return true; // stub: always available on native
  }

  @override
  Future<bool> requestPermissions() async {
    // TODO: use permission_handler pkg:
    //   await Permission.bluetooth.request()
    //   await Permission.bluetoothScan.request()
    //   await Permission.bluetoothConnect.request()
    //   await Permission.location.request()  // Required for BLE scan on Android
    debugPrint('[BLE] Requesting permissions... (stub — implement with permission_handler)');
    return true;
  }

  @override
  Stream<List<OfflinePeer>> discoverPeers({Duration timeout = const Duration(seconds: 30)}) {
    _discoveryController = StreamController<List<OfflinePeer>>.broadcast();

    // TODO: Replace with flutter_reactive_ble:
    //
    //   _ble.scanForDevices(withServices: [Uuid.parse(kAirIsDropServiceUuid)])
    //     .listen((ScanResult result) {
    //       if (result.rssi < kMinRssiThreshold) return; // ignore weak signals
    //
    //       final peer = OfflinePeer(
    //         id:           result.device.id,
    //         displayName:  result.device.name.isNotEmpty
    //                         ? result.device.name
    //                         : 'AirIsDrop-${result.device.id.substring(0, 6)}',
    //         protocol:     OfflineProtocol.ble,
    //         rssi:         result.rssi,
    //         isAirIsDrop:  result.serviceData.containsKey(Uuid.parse(kAirIsDropServiceUuid)),
    //       );
    //
    //       _peers.removeWhere((p) => p.id == peer.id);
    //       _peers.add(peer);
    //       _discoveryController?.add(List.from(_peers));
    //     });

    // Stub: emit a fake AirIsDrop peer for testing
    Future.delayed(const Duration(seconds: 2), () {
      _peers.add(const OfflinePeer(
        id:           'STUB-BLE-001',
        displayName:  'AirIsDrop-TestDevice',
        protocol:     OfflineProtocol.ble,
        rssi:         -65,
        isAirIsDrop:  true,
      ));
      _discoveryController?.add(List.from(_peers));
    });

    // Auto-timeout
    Future.delayed(timeout, () => _discoveryController?.close());

    return _discoveryController!.stream;
  }

  @override
  Future<void> stopDiscovery() async {
    // TODO: _ble.deinitialize() or cancel scan subscription
    await _discoveryController?.close();
    _discoveryController = null;
    _peers.clear();
    debugPrint('[BLE] Discovery stopped.');
  }

  @override
  Future<OfflineSession> connectToPeer(OfflinePeer peer) async {
    // TODO: flutter_reactive_ble connection:
    //
    //   final connection = _ble.connectToDevice(
    //     id: peer.id,
    //     servicesWithCharacteristicsToDiscover: {
    //       Uuid.parse(kAirIsDropServiceUuid): [
    //         Uuid.parse(kTransferCharacteristicUuid),
    //         Uuid.parse(kHandshakeCharacteristicUuid),
    //       ],
    //     },
    //     connectionTimeout: const Duration(seconds: 10),
    //   );

    debugPrint('[BLE] Connecting to peer: ${peer.id}');

    // Stub: simulate 1.5s connection time
    await Future.delayed(const Duration(milliseconds: 1500));

    return OfflineSession(
      sessionId: 'BLE-${DateTime.now().millisecondsSinceEpoch}',
      peer:      peer,
      protocol:  OfflineProtocol.ble,
      createdAt: DateTime.now(),
    );
  }

  @override
  Future<void> disconnect(OfflineSession session) async {
    // TODO: cancel connection stream subscription
    debugPrint('[BLE] Disconnected from session: ${session.sessionId}');
  }

  @override
  Future<void> dispose() async {
    await stopDiscovery();
    // TODO: _ble.deinitialize();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// STUB IMPLEMENTATION: WifiDirectDiscoveryService
// ─────────────────────────────────────────────────────────────────────────────

/// Wi-Fi Direct peer discovery using Google Nearby Connections API.
///
/// Android: Uses WifiP2pManager + NearbyConnections
/// iOS: Uses MultipeerConnectivity framework (via platform channel)
///
/// Service ID: "com.airisdrop.offline"
class WifiDirectDiscoveryService implements OfflinePeerDiscovery {
  static const String kServiceId = 'com.airisdrop.offline';
  static const String kStrategy  = 'P2P_CLUSTER'; // all devices discoverable

  @override
  Future<bool> isAvailable() async {
    if (kIsWeb) return false;
    // TODO: check Wi-Fi hardware availability
    // Android: WifiManager.isP2pSupported()
    // iOS: MCPeerID availability
    return true; // stub
  }

  @override
  Future<bool> requestPermissions() async {
    // Android: ACCESS_FINE_LOCATION, NEARBY_WIFI_DEVICES (Android 13+)
    // iOS: NSLocalNetworkUsageDescription + Bonjour services in Info.plist
    debugPrint('[WiFiDirect] Requesting permissions... (stub)');
    return true;
  }

  @override
  Stream<List<OfflinePeer>> discoverPeers({Duration timeout = const Duration(seconds: 30)}) {
    final controller = StreamController<List<OfflinePeer>>.broadcast();
    final peers = <OfflinePeer>[];

    // TODO: NearbyConnections.startDiscovery(serviceId, listener, strategy)
    // Callback:
    //   onEndpointFound(id, info) → peers.add(OfflinePeer(...)); emit
    //   onEndpointLost(id)        → peers.removeWhere(...); emit

    // Stub: emit a fake Wi-Fi Direct peer
    Future.delayed(const Duration(seconds: 1), () {
      peers.add(const OfflinePeer(
        id:           'STUB-WIFI-001',
        displayName:  'AirIsDrop-WiFi-Peer',
        protocol:     OfflineProtocol.wifiDirect,
        isAirIsDrop:  true,
      ));
      controller.add(List.from(peers));
    });

    Future.delayed(timeout, () => controller.close());
    return controller.stream;
  }

  @override
  Future<void> stopDiscovery() async {
    // TODO: NearbyConnections.stopDiscovery()
    debugPrint('[WiFiDirect] Discovery stopped.');
  }

  @override
  Future<OfflineSession> connectToPeer(OfflinePeer peer) async {
    // TODO: NearbyConnections.requestConnection(peer.id, connectionCallback)
    // Then: acceptConnection(peer.id, payloadCallback)
    debugPrint('[WiFiDirect] Connecting to peer: ${peer.id}');
    await Future.delayed(const Duration(milliseconds: 800));

    return OfflineSession(
      sessionId: 'WIFI-${DateTime.now().millisecondsSinceEpoch}',
      peer:      peer,
      protocol:  OfflineProtocol.wifiDirect,
      createdAt: DateTime.now(),
    );
  }

  @override
  Future<void> disconnect(OfflineSession session) async {
    // TODO: NearbyConnections.disconnectFromEndpoint(session.peer.id)
    debugPrint('[WiFiDirect] Disconnected from: ${session.sessionId}');
  }

  @override
  Future<void> dispose() async {
    await stopDiscovery();
    // TODO: NearbyConnections.stopAllEndpoints()
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// FACTORY: OfflineTransferService
// Selects the best available transport automatically.
// ─────────────────────────────────────────────────────────────────────────────

class OfflineTransferService {
  static OfflinePeerDiscovery? _instance;

  /// Returns the best available offline discovery service.
  /// Priority: Wi-Fi Direct > BLE
  static Future<OfflinePeerDiscovery> getBestAvailable() async {
    if (_instance != null) return _instance!;

    final wifiDirect = WifiDirectDiscoveryService();
    if (await wifiDirect.isAvailable() && await wifiDirect.requestPermissions()) {
      debugPrint('[OfflineTransfer] Using Wi-Fi Direct transport.');
      return _instance = wifiDirect;
    }

    final ble = BleDiscoveryService();
    if (await ble.isAvailable() && await ble.requestPermissions()) {
      debugPrint('[OfflineTransfer] Using BLE transport.');
      return _instance = ble;
    }

    throw OfflineTransferException(
      'No offline transport available. Enable Bluetooth or Wi-Fi on this device.',
      OfflineTransferError.noTransportAvailable,
    );
  }

  /// Reset cached instance (for testing / transport switch)
  static void resetInstance() => _instance = null;
}

// ─────────────────────────────────────────────────────────────────────────────
// EXCEPTIONS
// ─────────────────────────────────────────────────────────────────────────────

enum OfflineTransferError {
  noTransportAvailable,
  permissionDenied,
  connectionFailed,
  transferFailed,
  checksumMismatch,
  sessionExpired,
  peerOutOfRange,
}

class OfflineTransferException implements Exception {
  final String message;
  final OfflineTransferError error;

  const OfflineTransferException(this.message, this.error);

  @override
  String toString() => 'OfflineTransferException(${error.name}): $message';
}
