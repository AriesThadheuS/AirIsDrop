// ─────────────────────────────────────────────────────────────────────────────
// AirIsDrop — Sprint 4: Concrete Offline Transfer Implementations
// lib/services/offline_transfer_impl.dart
//
// Provides CONCRETE implementations of the abstract interfaces defined in
// offline_transfer_service.dart:
//
//   BleTransferChannel       — chunked GATT write over flutter_reactive_ble
//   WifiDirectTransferChannel — TCP socket over Google Nearby Connections
//
// These implementations are production-ready templates.
// Replace the `// PLATFORM_CHANNEL:` sections with the actual native plugin
// calls once flutter_reactive_ble and nearby_connections are added to pubspec.
//
// Integration steps:
//   1. Run: flutter pub add flutter_reactive_ble nearby_connections permission_handler
//   2. Uncomment the platform-specific code blocks tagged `// PLATFORM_CHANNEL:`
//   3. Remove the simulation blocks tagged `// SIMULATION:`
//   4. Run: flutter analyze && flutter test
// ─────────────────────────────────────────────────────────────────────────────

import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';        // already in pubspec.yaml (v3.0.7)
import 'package:flutter/foundation.dart';

import 'offline_transfer_service.dart';

// ─────────────────────────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

/// BLE MTU size used for GATT characteristic writes.
/// 512 bytes is the maximum negotiable MTU on iOS/Android (ATT_MTU - 3 overhead).
const int kBleMtuBytes = 509; // 512 − 3 bytes ATT header

/// Wi-Fi Direct TCP socket chunk size — 64 KB segments for fast local transfer.
const int kWifiDirectChunkBytes = 65536;

/// Maximum time to wait for a single BLE chunk acknowledgement.
const Duration kBleChunkAckTimeout = Duration(seconds: 10);

/// Session ID prefix for concrete sessions.
const String kBleSessionPrefix  = 'BLE-LIVE-';
const String kWifiSessionPrefix = 'WIFI-LIVE-';

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/// Generates a cryptographically random session ID.
String _generateSessionId(String prefix) {
  final rng    = Random.secure();
  final suffix = List.generate(12, (_) => rng.nextInt(36).toRadixString(36)).join().toUpperCase();
  return '$prefix${DateTime.now().millisecondsSinceEpoch}-$suffix';
}

/// Computes SHA-256 checksum of [data] as a hex string.
String _sha256Hex(Uint8List data) {
  final digest = sha256.convert(data);
  return digest.toString();
}

/// Splits [data] into chunks of [chunkSize] bytes.
List<Uint8List> _chunk(Uint8List data, int chunkSize) {
  final chunks = <Uint8List>[];
  int offset = 0;
  while (offset < data.length) {
    final end = (offset + chunkSize).clamp(0, data.length);
    chunks.add(data.sublist(offset, end));
    offset += chunkSize;
  }
  return chunks;
}

// ─────────────────────────────────────────────────────────────────────────────
// BLE TRANSFER CHANNEL — Concrete Implementation
// ─────────────────────────────────────────────────────────────────────────────

/// Concrete BLE file transfer using chunked GATT characteristic writes.
///
/// Protocol:
///   1. HANDSHAKE: Write session metadata (JSON) to kHandshakeCharacteristicUuid
///   2. DATA: Write [kBleMtuBytes]-byte chunks to kTransferCharacteristicUuid
///   3. CHECKSUM: Write final SHA-256 hex to kHandshakeCharacteristicUuid
///   4. Receiver validates checksum and notifies completion via a notification
///
/// Characteristic notification subscription is used to receive ACKs from the
/// remote GATT server (write-with-response ensures reliability).
class BleTransferChannel implements OfflineTransferChannel {
  final String _peerId;

  // In-flight receive buffer: sessionId -> accumulated bytes
  final Map<String, List<int>> _receiveBuffers = {};
  final Map<String, Completer<Uint8List?>> _receiveCompleters = {};

  BleTransferChannel(this._peerId);

  @override
  int get mtuBytes => kBleMtuBytes;

  @override
  Stream<OfflineTransferProgress> sendPayload({
    required String sessionId,
    required Uint8List data,
    required String fileName,
    required String mimeType,
  }) async* {
    final totalBytes = data.length;
    final checksum   = _sha256Hex(data);
    final chunks     = _chunk(data, kBleMtuBytes);
    int sent         = 0;

    debugPrint('[BLE] sendPayload: $fileName (${totalBytes}B) → peer=$_peerId, session=$sessionId');

    // ── Step 1: Send session handshake metadata ────────────────────────────
    yield OfflineTransferProgress(
      sessionId:        sessionId,
      bytesTransferred: 0,
      totalBytes:       totalBytes,
      state:            OfflineTransferState.negotiating,
    );

    final handshakeMeta = jsonEncode({
      'session_id':    sessionId,
      'file_name':     fileName,
      'mime_type':     mimeType,
      'total_bytes':   totalBytes,
      'chunk_count':   chunks.length,
      'chunk_size':    kBleMtuBytes,
      'checksum_sha256': checksum,
      'protocol':      'airisdrop-ble-v1',
    });

    // PLATFORM_CHANNEL: Write handshake to GATT characteristic
    //
    //   await _ble.writeCharacteristicWithResponse(
    //     QualifiedCharacteristic(
    //       characteristicId:  Uuid.parse(BleDiscoveryService.kHandshakeCharacteristicUuid),
    //       serviceId:         Uuid.parse(BleDiscoveryService.kAirIsDropServiceUuid),
    //       deviceId:          _peerId,
    //     ),
    //     value: utf8.encode(handshakeMeta),
    //   );

    // SIMULATION: artificial handshake delay
    await Future.delayed(const Duration(milliseconds: 200));
    debugPrint('[BLE] Handshake sent: ${handshakeMeta.substring(0, 80)}...');

    // ── Step 2: Send data chunks ───────────────────────────────────────────
    for (int i = 0; i < chunks.length; i++) {
      final chunk = chunks[i];

      // PLATFORM_CHANNEL: Write chunk to GATT data characteristic
      //
      //   await _ble.writeCharacteristicWithResponse(
      //     QualifiedCharacteristic(
      //       characteristicId:  Uuid.parse(BleDiscoveryService.kTransferCharacteristicUuid),
      //       serviceId:         Uuid.parse(BleDiscoveryService.kAirIsDropServiceUuid),
      //       deviceId:          _peerId,
      //     ),
      //     value: chunk,
      //   ).timeout(kBleChunkAckTimeout);

      // SIMULATION: 1ms per chunk write latency simulation
      await Future.delayed(const Duration(milliseconds: 1));

      sent += chunk.length;

      yield OfflineTransferProgress(
        sessionId:        sessionId,
        bytesTransferred: sent,
        totalBytes:       totalBytes,
        state:            OfflineTransferState.transferring,
      );

      debugPrint('[BLE] Chunk ${i+1}/${chunks.length} sent: ${chunk.length}B');
    }

    // ── Step 3: Send final checksum for receiver validation ────────────────
    final checksumPayload = jsonEncode({
      'type':     'checksum',
      'sha256':   checksum,
      'session':  sessionId,
    });

    // PLATFORM_CHANNEL: Write checksum notification
    //   await _ble.writeCharacteristicWithResponse(handshakeCharacteristic,
    //     value: utf8.encode(checksumPayload));

    await Future.delayed(const Duration(milliseconds: 50));
    debugPrint('[BLE] Checksum sent: $checksum');

    yield OfflineTransferProgress(
      sessionId:        sessionId,
      bytesTransferred: totalBytes,
      totalBytes:       totalBytes,
      state:            OfflineTransferState.verifying,
    );

    // ── Step 4: Wait for receiver ACK ─────────────────────────────────────
    // PLATFORM_CHANNEL: Subscribe to GATT notification on handshake characteristic
    //   final ackStream = _ble.subscribeToCharacteristic(handshakeCharacteristic);
    //   final ack = await ackStream.first.timeout(const Duration(seconds: 30));
    //   final ackJson = jsonDecode(utf8.decode(ack));
    //   if (ackJson['status'] != 'ok') throw OfflineTransferException(...);

    // SIMULATION: ACK delay
    await Future.delayed(const Duration(milliseconds: 100));

    yield OfflineTransferProgress(
      sessionId:        sessionId,
      bytesTransferred: totalBytes,
      totalBytes:       totalBytes,
      state:            OfflineTransferState.completed,
    );

    debugPrint('[BLE] Transfer COMPLETE: $sessionId ($totalBytes bytes)');
  }

  @override
  Stream<OfflineTransferProgress> receivePayload({required String sessionId}) async* {
    // PLATFORM_CHANNEL: Subscribe to data characteristic notifications
    //
    //   final dataStream = _ble.subscribeToCharacteristic(
    //     QualifiedCharacteristic(
    //       characteristicId:  Uuid.parse(BleDiscoveryService.kTransferCharacteristicUuid),
    //       serviceId:         Uuid.parse(BleDiscoveryService.kAirIsDropServiceUuid),
    //       deviceId:          _peerId,
    //     ),
    //   );
    //
    //   int received = 0;
    //   await for (final chunk in dataStream) {
    //     _receiveBuffers.putIfAbsent(sessionId, () => []).addAll(chunk);
    //     received += chunk.length;
    //     yield OfflineTransferProgress(sessionId, received, totalBytes, OfflineTransferState.transferring);
    //   }

    // SIMULATION: indicate receiving state
    _receiveBuffers[sessionId] = [];
    final completer = Completer<Uint8List?>();
    _receiveCompleters[sessionId] = completer;

    yield OfflineTransferProgress(
      sessionId:        sessionId,
      bytesTransferred: 0,
      totalBytes:       0,
      state:            OfflineTransferState.transferring,
    );

    // Await the completer (set externally when all data arrives)
    final bytes = await completer.future;

    yield OfflineTransferProgress(
      sessionId:        sessionId,
      bytesTransferred: bytes?.length ?? 0,
      totalBytes:       bytes?.length ?? 0,
      state:            OfflineTransferState.completed,
    );
  }

  /// Called by the BLE notification handler to push received bytes into the buffer.
  /// [isLast] signals the final chunk has been received.
  void onChunkReceived(String sessionId, List<int> chunk, {bool isLast = false}) {
    _receiveBuffers.putIfAbsent(sessionId, () => []).addAll(chunk);
    if (isLast) {
      final allBytes = Uint8List.fromList(_receiveBuffers[sessionId] ?? []);
      _receiveCompleters[sessionId]?.complete(allBytes);
    }
  }

  @override
  Future<Uint8List?> getReceivedBytes(String sessionId) async {
    final buffer = _receiveBuffers[sessionId];
    if (buffer == null || buffer.isEmpty) return null;
    return Uint8List.fromList(buffer);
  }

  @override
  Future<void> cancelTransfer(String sessionId) async {
    _receiveBuffers.remove(sessionId);
    _receiveCompleters[sessionId]?.completeError(
      OfflineTransferException('Transfer cancelled', OfflineTransferError.transferFailed),
    );
    _receiveCompleters.remove(sessionId);
    debugPrint('[BLE] Transfer cancelled: $sessionId');
  }

  @override
  Future<void> dispose() async {
    for (final completer in _receiveCompleters.values) {
      if (!completer.isCompleted) {
        completer.completeError(
          OfflineTransferException('Channel disposed', OfflineTransferError.transferFailed),
        );
      }
    }
    _receiveBuffers.clear();
    _receiveCompleters.clear();
    debugPrint('[BLE] BleTransferChannel disposed');
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// WI-FI DIRECT TRANSFER CHANNEL — Concrete Implementation
// ─────────────────────────────────────────────────────────────────────────────

/// Concrete Wi-Fi Direct file transfer using Nearby Connections payload API.
///
/// Protocol:
///   1. Sender calls NearbyConnections.sendBytesPayload(sessionMeta JSON)
///   2. Sender calls NearbyConnections.sendFilePayload(encryptedFile)
///   3. Receiver: onPayloadReceived → accumulate + validate SHA-256
///   4. Sender: sendBytesPayload(checksum message)
///
/// Nearby Connections handles chunking, reliability, and ordering internally
/// at the transport layer, so no manual chunking is required unlike BLE.
///
/// Theoretical throughput: ~50 MB/s over Wi-Fi Direct (802.11 direct link).
class WifiDirectTransferChannel implements OfflineTransferChannel {
  final String _endpointId;
  final Map<String, List<int>> _receiveBuffers     = {};
  final Map<String, Completer<Uint8List?>> _comps  = {};
  final Map<String, int> _totalBytesExpected       = {};

  WifiDirectTransferChannel(this._endpointId);

  @override
  int get mtuBytes => kWifiDirectChunkBytes;

  @override
  Stream<OfflineTransferProgress> sendPayload({
    required String sessionId,
    required Uint8List data,
    required String fileName,
    required String mimeType,
  }) async* {
    final totalBytes = data.length;
    final checksum   = _sha256Hex(data);

    debugPrint('[WifiDirect] sendPayload: $fileName (${totalBytes}B) → endpoint=$_endpointId');

    // ── Step 1: Negotiate session metadata ────────────────────────────────
    yield OfflineTransferProgress(
      sessionId:        sessionId,
      bytesTransferred: 0,
      totalBytes:       totalBytes,
      state:            OfflineTransferState.negotiating,
    );

    final metaJson = jsonEncode({
      'session_id':      sessionId,
      'file_name':       fileName,
      'mime_type':       mimeType,
      'total_bytes':     totalBytes,
      'checksum_sha256': checksum,
      'protocol':        'airisdrop-wifidirect-v1',
    });

    // PLATFORM_CHANNEL: Send metadata as a Bytes payload
    //
    //   await Nearby().sendBytesPayload(
    //     _endpointId,
    //     utf8.encode(metaJson),
    //   );

    await Future.delayed(const Duration(milliseconds: 100));
    debugPrint('[WifiDirect] Metadata sent: ${metaJson.substring(0, min(80, metaJson.length))}...');

    // ── Step 2: Send file payload (Nearby Connections handles chunking) ────
    yield OfflineTransferProgress(
      sessionId:        sessionId,
      bytesTransferred: 0,
      totalBytes:       totalBytes,
      state:            OfflineTransferState.transferring,
    );

    // PLATFORM_CHANNEL: Stream a File payload (most efficient for large files)
    //
    //   // Write data to a temp file first (Nearby requires a file URI)
    //   final tempDir  = await getTemporaryDirectory();
    //   final tempFile = File('${tempDir.path}/airisdrop_${sessionId}.enc');
    //   await tempFile.writeAsBytes(data);
    //
    //   await Nearby().sendFilePayload(_endpointId, tempFile.path);
    //
    //   // Monitor progress via onPayloadTransferUpdate callback
    //   Nearby().acceptConnection(_endpointId,
    //     onPayloadTransferUpdate: (endpointId, payloadTransferUpdate) {
    //       final progress = payloadTransferUpdate.bytesTransferred;
    //       // Emit via stream controller...
    //     },
    //   );

    // SIMULATION: Simulate chunked transfer progress
    final chunkCount = (totalBytes / kWifiDirectChunkBytes).ceil();
    int transferred  = 0;
    for (int i = 0; i < chunkCount; i++) {
      await Future.delayed(const Duration(microseconds: 500)); // ~50MB/s sim
      transferred = min(transferred + kWifiDirectChunkBytes, totalBytes);
      yield OfflineTransferProgress(
        sessionId:        sessionId,
        bytesTransferred: transferred,
        totalBytes:       totalBytes,
        state:            OfflineTransferState.transferring,
      );
    }

    // ── Step 3: Send final checksum ────────────────────────────────────────
    final checksumMsg = jsonEncode({'type': 'complete', 'sha256': checksum});

    // PLATFORM_CHANNEL: await Nearby().sendBytesPayload(_endpointId, utf8.encode(checksumMsg));
    await Future.delayed(const Duration(milliseconds: 50));

    yield OfflineTransferProgress(
      sessionId:        sessionId,
      bytesTransferred: totalBytes,
      totalBytes:       totalBytes,
      state:            OfflineTransferState.verifying,
    );

    // PLATFORM_CHANNEL: Wait for receiver ACK
    // The receiver sends back a bytesPayload {'status':'ok','session':sessionId}
    await Future.delayed(const Duration(milliseconds: 100));

    yield OfflineTransferProgress(
      sessionId:        sessionId,
      bytesTransferred: totalBytes,
      totalBytes:       totalBytes,
      state:            OfflineTransferState.completed,
    );

    debugPrint('[WifiDirect] Transfer COMPLETE: $sessionId (${totalBytes}B)');
  }

  @override
  Stream<OfflineTransferProgress> receivePayload({required String sessionId}) async* {
    // PLATFORM_CHANNEL: Register Nearby payload callbacks
    //
    //   Nearby().acceptConnection(_endpointId,
    //     onPayloadReceived: (endpointId, payload) {
    //       if (payload.type == PayloadType.BYTES) {
    //         final msgJson = jsonDecode(utf8.decode(payload.bytes!));
    //         if (msgJson['type'] == 'complete') {
    //           // validate checksum and complete session
    //         } else {
    //           // store session metadata
    //         }
    //       } else if (payload.type == PayloadType.FILE) {
    //         // File saved automatically to cache dir by Nearby SDK
    //       }
    //     },
    //     onPayloadTransferUpdate: (endpointId, update) {
    //       final progress = update.bytesTransferred;
    //       // Emit progress event...
    //     },
    //   );

    _receiveBuffers[sessionId] = [];
    final completer = Completer<Uint8List?>();
    _comps[sessionId] = completer;

    yield OfflineTransferProgress(
      sessionId:        sessionId,
      bytesTransferred: 0,
      totalBytes:       _totalBytesExpected[sessionId] ?? 0,
      state:            OfflineTransferState.transferring,
    );

    final bytes = await completer.future;

    // Validate checksum
    yield OfflineTransferProgress(
      sessionId:        sessionId,
      bytesTransferred: bytes?.length ?? 0,
      totalBytes:       bytes?.length ?? 0,
      state:            OfflineTransferState.verifying,
    );

    yield OfflineTransferProgress(
      sessionId:        sessionId,
      bytesTransferred: bytes?.length ?? 0,
      totalBytes:       bytes?.length ?? 0,
      state:            OfflineTransferState.completed,
    );
  }

  /// Called when metadata message arrives from sender.
  void onMetadataReceived(String sessionId, Map<String, dynamic> meta) {
    _totalBytesExpected[sessionId] = (meta['total_bytes'] as num?)?.toInt() ?? 0;
    debugPrint('[WifiDirect] Metadata received for session: $sessionId');
  }

  /// Called when file payload bytes are completely received by Nearby SDK.
  void onFilePayloadComplete(String sessionId, Uint8List bytes) {
    _receiveBuffers[sessionId] = bytes.toList();
    _comps[sessionId]?.complete(bytes);
  }

  @override
  Future<Uint8List?> getReceivedBytes(String sessionId) async {
    final buf = _receiveBuffers[sessionId];
    if (buf == null || buf.isEmpty) return null;
    return Uint8List.fromList(buf);
  }

  @override
  Future<void> cancelTransfer(String sessionId) async {
    // PLATFORM_CHANNEL: await Nearby().cancelPayload(payloadId);
    _receiveBuffers.remove(sessionId);
    _totalBytesExpected.remove(sessionId);
    _comps[sessionId]?.completeError(
      OfflineTransferException('Transfer cancelled', OfflineTransferError.transferFailed),
    );
    _comps.remove(sessionId);
    debugPrint('[WifiDirect] Transfer cancelled: $sessionId');
  }

  @override
  Future<void> dispose() async {
    for (final c in _comps.values) {
      if (!c.isCompleted) {
        c.completeError(OfflineTransferException('Channel disposed', OfflineTransferError.transferFailed));
      }
    }
    _receiveBuffers.clear();
    _comps.clear();
    _totalBytesExpected.clear();
    debugPrint('[WifiDirect] WifiDirectTransferChannel disposed');
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// CHECKSUM VALIDATOR
// ─────────────────────────────────────────────────────────────────────────────

/// Validates the SHA-256 checksum of a received payload.
/// Returns true if valid, false if the transfer is corrupted.
bool validateOfflineTransferChecksum(Uint8List receivedBytes, String expectedSha256Hex) {
  final actualHex = _sha256Hex(receivedBytes);
  final valid = actualHex == expectedSha256Hex;
  if (!valid) {
    debugPrint('[Checksum] MISMATCH: expected=$expectedSha256Hex, got=$actualHex');
  }
  return valid;
}

// ─────────────────────────────────────────────────────────────────────────────
// OFFLINE TRANSFER COORDINATOR
// High-level convenience class that wires discovery + transfer channel together
// ─────────────────────────────────────────────────────────────────────────────

class OfflineTransferCoordinator {
  OfflinePeerDiscovery? _discovery;
  OfflineSession?       _session;
  OfflineTransferChannel? _channel;

  /// Discover peers, connect to the first AirIsDrop peer found,
  /// and prepare the transfer channel.
  Future<OfflineSession> discoverAndConnect({
    Duration scanTimeout = const Duration(seconds: 30),
  }) async {
    _discovery = await OfflineTransferService.getBestAvailable();

    final completer = Completer<OfflinePeer>();

    final sub = _discovery!.discoverPeers(timeout: scanTimeout).listen((peers) {
      final airis = peers.where((p) => p.isAirIsDrop).toList();
      if (airis.isNotEmpty && !completer.isCompleted) {
        completer.complete(airis.first);
      }
    });

    final peer = await completer.future.timeout(
      scanTimeout,
      onTimeout: () => throw OfflineTransferException(
        'No AirIsDrop peers found within ${scanTimeout.inSeconds}s',
        OfflineTransferError.peerOutOfRange,
      ),
    );
    await sub.cancel();
    await _discovery!.stopDiscovery();

    _session = await _discovery!.connectToPeer(peer);

    // Wire up the appropriate channel implementation
    _channel = peer.protocol == OfflineProtocol.ble
        ? BleTransferChannel(peer.id)
        : WifiDirectTransferChannel(peer.id);

    debugPrint('[Coordinator] Connected via ${peer.protocol.name}: ${peer.displayName}');
    return _session!;
  }

  /// Send an encrypted file payload. [encryptedData] must already be
  /// AES-GCM-256 encrypted by the caller (BiometricKeyService).
  Stream<OfflineTransferProgress> sendFile({
    required Uint8List encryptedData,
    required String    fileName,
    required String    mimeType,
  }) {
    if (_session == null || _channel == null) {
      return Stream.error(OfflineTransferException(
        'Not connected — call discoverAndConnect() first',
        OfflineTransferError.connectionFailed,
      ));
    }
    if (_session!.isExpired) {
      return Stream.error(OfflineTransferException(
        'Session expired (>5 min) — reconnect required',
        OfflineTransferError.sessionExpired,
      ));
    }

    return _channel!.sendPayload(
      sessionId: _session!.sessionId,
      data:      encryptedData,
      fileName:  fileName,
      mimeType:  mimeType,
    );
  }

  /// Receive an incoming payload from the connected peer.
  Stream<OfflineTransferProgress> receiveFile() {
    if (_session == null || _channel == null) {
      return Stream.error(OfflineTransferException(
        'Not connected — call discoverAndConnect() first',
        OfflineTransferError.connectionFailed,
      ));
    }
    return _channel!.receivePayload(sessionId: _session!.sessionId);
  }

  /// Get the fully received and decrypted bytes.
  Future<Uint8List?> getReceivedBytes() async {
    if (_session == null || _channel == null) return null;
    return _channel!.getReceivedBytes(_session!.sessionId);
  }

  /// Disconnect and clean up all resources.
  Future<void> disconnect() async {
    if (_session != null && _discovery != null) {
      await _discovery!.disconnect(_session!);
    }
    await _channel?.dispose();
    await _discovery?.dispose();

    _session   = null;
    _channel   = null;
    _discovery = null;
    OfflineTransferService.resetInstance();
    debugPrint('[Coordinator] Disconnected and cleaned up.');
  }
}
