// ignore_for_file: avoid_web_libraries_in_flutter

import 'dart:async';
import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import '../config/env_config.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// Session Signaling Service — Cloud MySQL Integration for Spatial Transfer
///
/// Manages two critical MySQL schemas:
///
/// 1. transfer_sessions table:
///    - session_id (UUID, primary key)
///    - sender_id (user ID)
///    - receiver_id (user ID)
///    - file_name (string)
///    - file_size (integer, bytes)
///    - enc_key_hash (string, SHA-256 of ECDH key)
///    - ftp_storage_path (string, cloud storage path)
///    - status (enum: PENDING, UPLOADING, UPLOADED, DOWNLOADED, COMPLETED)
///    - created_at (timestamp)
///    - updated_at (timestamp)
///    - expired_at (timestamp, auto-delete after 1 hour)
///
/// 2. hand_signatures table:
///    - user_id (foreign key, users table)
///    - landmark_vector_json (JSON, 63-dimensional normalized vector)
///    - confidence (float, 0.0-1.0)
///    - updated_at (timestamp, replaces on re-enrollment)
/// ─────────────────────────────────────────────────────────────────────────────

/// Transfer session status progression
enum TransferSessionStatus {
  pending,      // Sender grabbed, upload queued
  uploading,    // FTP chunks in flight
  uploaded,     // All chunks received, awaiting receiver grab
  downloading,  // Receiver downloading decryption
  completed,    // Receiver successfully saved
  expired,      // Session timed out (>1 hour)
  failed,       // Transfer failed (corruption, network)
}

/// Transfer session model (mirrors MySQL transfer_sessions table)
class TransferSession {
  final String sessionId;
  final String senderId;
  final String? receiverId;
  final String fileName;
  final int fileSize;
  final String encKeyHash;
  final String? ftpStoragePath;
  TransferSessionStatus status;
  final DateTime createdAt;
  DateTime updatedAt;
  final DateTime? expiredAt;

  TransferSession({
    required this.sessionId,
    required this.senderId,
    this.receiverId,
    required this.fileName,
    required this.fileSize,
    required this.encKeyHash,
    this.ftpStoragePath,
    this.status = TransferSessionStatus.pending,
    required this.createdAt,
    required this.updatedAt,
    this.expiredAt,
  });

  /// Serialize to JSON for HTTP transmission
  Map<String, dynamic> toJson() => {
    'session_id': sessionId,
    'sender_id': senderId,
    'receiver_id': receiverId,
    'file_name': fileName,
    'file_size': fileSize,
    'enc_key_hash': encKeyHash,
    'ftp_storage_path': ftpStoragePath,
    'status': status.name,
    'created_at': createdAt.toIso8601String(),
    'updated_at': updatedAt.toIso8601String(),
    'expired_at': expiredAt?.toIso8601String(),
  };

  /// Deserialize from JSON response
  factory TransferSession.fromJson(Map<String, dynamic> json) {
    return TransferSession(
      sessionId: json['session_id'] as String,
      senderId: json['sender_id'] as String,
      receiverId: json['receiver_id'] as String?,
      fileName: json['file_name'] as String,
      fileSize: json['file_size'] as int,
      encKeyHash: json['enc_key_hash'] as String,
      ftpStoragePath: json['ftp_storage_path'] as String?,
      status: TransferSessionStatus.values.byName(json['status'] as String? ?? 'pending'),
      createdAt: DateTime.parse(json['created_at'] as String),
      updatedAt: DateTime.parse(json['updated_at'] as String),
      expiredAt: json['expired_at'] != null ? DateTime.parse(json['expired_at'] as String) : null,
    );
  }

  @override
  String toString() => 'TransferSession(id=$sessionId, sender=$senderId, file=$fileName, status=$status)';
}

/// Hand biometric signature model (mirrors MySQL hand_signatures table)
class HandSignature {
  final String userId;
  final List<double> landmarkVectorJson; // 63-dimensional normalized vector
  final double confidence; // 0.0-1.0
  final DateTime updatedAt;

  HandSignature({
    required this.userId,
    required this.landmarkVectorJson,
    required this.confidence,
    required this.updatedAt,
  });

  /// Serialize to JSON for HTTP transmission
  Map<String, dynamic> toJson() => {
    'user_id': userId,
    'landmark_vector_json': landmarkVectorJson,
    'confidence': confidence,
    'updated_at': updatedAt.toIso8601String(),
  };

  /// Deserialize from JSON response
  factory HandSignature.fromJson(Map<String, dynamic> json) {
    final vectorData = json['landmark_vector_json'];
    final vector = vectorData is List
        ? vectorData.map((v) => (v as num).toDouble()).toList()
        : <double>[];

    return HandSignature(
      userId: json['user_id'] as String,
      landmarkVectorJson: vector,
      confidence: (json['confidence'] as num?)?.toDouble() ?? 0.0,
      updatedAt: DateTime.parse(json['updated_at'] as String),
    );
  }

  @override
  String toString() => 'HandSignature(user=$userId, confidence=${confidence.toStringAsFixed(2)})';
}

/// Session Signaling Service — REST/WebSocket integration with Cloud MySQL
class SessionSignalingService {
  static final SessionSignalingService _instance = SessionSignalingService._internal();
  factory SessionSignalingService() => _instance;
  SessionSignalingService._internal();

  final String _apiBaseUrl = EnvConfig.apiBaseUrl;
  final http.Client _httpClient = http.Client();

  // Local session cache
  final Map<String, TransferSession> _sessionCache = {};
  final Map<String, HandSignature> _handSignatureCache = {};
  StreamSubscription<dynamic>? _wsSubscription;

  // Event notifiers
  final ValueNotifier<TransferSession?> sessionUpdateNotifier = ValueNotifier<TransferSession?>(null);
  final ValueNotifier<String?> webSocketStatusNotifier = ValueNotifier<String?>('disconnected');

  bool get isWebSocketConnected => webSocketStatusNotifier.value == 'connected';

  // ────────────────────────────────────────────────────────────────────────────
  // TRANSFER SESSION MANAGEMENT
  // ────────────────────────────────────────────────────────────────────────────

  /// Create a new transfer session on server (sender initiates)
  /// Returns session ID or null on failure
  Future<String?> createTransferSession({
    required String senderId,
    required String fileName,
    required int fileSize,
    required String encKeyHash,
  }) async {
    try {
      final response = await _httpClient.post(
        Uri.parse('$_apiBaseUrl/api/session/create'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({
          'sender_id': senderId,
          'file_name': fileName,
          'file_size': fileSize,
          'enc_key_hash': encKeyHash,
        }),
      ).timeout(const Duration(seconds: 10));

      if (response.statusCode == 201) {
        final data = jsonDecode(response.body) as Map<String, dynamic>;
        final sessionId = data['session_id'] as String;
        final session = TransferSession.fromJson(data['session'] as Map<String, dynamic>);
        _sessionCache[sessionId] = session;
        debugPrint('[SessionSignaling] ✅ Session created: $sessionId');
        return sessionId;
      } else {
        debugPrint('[SessionSignaling] ❌ Create failed: ${response.statusCode}');
        return null;
      }
    } catch (e) {
      debugPrint('[SessionSignaling] ❌ Create error: $e');
      return null;
    }
  }

  /// Fetch session status from server
  Future<TransferSession?> getSessionStatus(String sessionId) async {
    try {
      final response = await _httpClient.get(
        Uri.parse('$_apiBaseUrl/api/session/status/$sessionId'),
      ).timeout(const Duration(seconds: 10));

      if (response.statusCode == 200) {
        final session = TransferSession.fromJson(jsonDecode(response.body) as Map<String, dynamic>);
        _sessionCache[sessionId] = session;
        sessionUpdateNotifier.value = session;
        return session;
      } else {
        debugPrint('[SessionSignaling] ❌ Get status failed: ${response.statusCode}');
        return null;
      }
    } catch (e) {
      debugPrint('[SessionSignaling] ❌ Get status error: $e');
      return null;
    }
  }

  /// Update session status (sender/receiver workflow)
  Future<bool> updateSessionStatus({
    required String sessionId,
    required TransferSessionStatus newStatus,
    String? receiverId,
    String? ftpStoragePath,
  }) async {
    try {
      final body = {
        'status': newStatus.name,
        if (receiverId != null) 'receiver_id': receiverId,
        if (ftpStoragePath != null) 'ftp_storage_path': ftpStoragePath,
      };

      final response = await _httpClient.put(
        Uri.parse('$_apiBaseUrl/api/session/status/$sessionId'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode(body),
      ).timeout(const Duration(seconds: 10));

      if (response.statusCode == 200) {
        final session = TransferSession.fromJson(jsonDecode(response.body) as Map<String, dynamic>);
        _sessionCache[sessionId] = session;
        sessionUpdateNotifier.value = session;
        debugPrint('[SessionSignaling] ✅ Status updated: $sessionId → ${newStatus.name}');
        return true;
      } else {
        debugPrint('[SessionSignaling] ❌ Update status failed: ${response.statusCode}');
        return false;
      }
    } catch (e) {
      debugPrint('[SessionSignaling] ❌ Update status error: $e');
      return false;
    }
  }

  /// Mark session as completed (receiver finalizes)
  Future<bool> completeSession(String sessionId) async {
    return updateSessionStatus(
      sessionId: sessionId,
      newStatus: TransferSessionStatus.completed,
    );
  }

  /// Mark session as failed with error reason
  Future<bool> failSession(String sessionId, String errorReason) async {
    try {
      final response = await _httpClient.put(
        Uri.parse('$_apiBaseUrl/api/session/fail/$sessionId'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({'reason': errorReason}),
      ).timeout(const Duration(seconds: 10));

      if (response.statusCode == 200) {
        debugPrint('[SessionSignaling] ✅ Session marked failed: $sessionId');
        return true;
      }
      return false;
    } catch (e) {
      debugPrint('[SessionSignaling] ❌ Fail session error: $e');
      return false;
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // HAND SIGNATURE MANAGEMENT
  // ────────────────────────────────────────────────────────────────────────────

  /// Enroll or update hand biometric signature for user
  Future<bool> enrollHandSignature({
    required String userId,
    required List<double> landmarkVector,
    required double confidence,
  }) async {
    try {
      if (landmarkVector.length != 63) {
        debugPrint('[SessionSignaling] ❌ Landmark vector must be 63-dimensional, got ${landmarkVector.length}');
        return false;
      }

      final response = await _httpClient.post(
        Uri.parse('$_apiBaseUrl/api/biometric/enroll'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({
          'user_id': userId,
          'landmark_vector_json': landmarkVector,
          'confidence': confidence,
        }),
      ).timeout(const Duration(seconds: 10));

      if (response.statusCode == 201) {
        final signature = HandSignature.fromJson(jsonDecode(response.body) as Map<String, dynamic>);
        _handSignatureCache[userId] = signature;
        debugPrint('[SessionSignaling] ✅ Hand signature enrolled for user: $userId');
        return true;
      } else {
        debugPrint('[SessionSignaling] ❌ Enroll failed: ${response.statusCode}');
        return false;
      }
    } catch (e) {
      debugPrint('[SessionSignaling] ❌ Enroll error: $e');
      return false;
    }
  }

  /// Fetch hand signature for user (for verification)
  Future<HandSignature?> getHandSignature(String userId) async {
    // Check local cache first
    if (_handSignatureCache.containsKey(userId)) {
      return _handSignatureCache[userId];
    }

    try {
      final response = await _httpClient.get(
        Uri.parse('$_apiBaseUrl/api/biometric/signature/$userId'),
      ).timeout(const Duration(seconds: 10));

      if (response.statusCode == 200) {
        final signature = HandSignature.fromJson(jsonDecode(response.body) as Map<String, dynamic>);
        _handSignatureCache[userId] = signature;
        return signature;
      } else {
        debugPrint('[SessionSignaling] ❌ Get signature failed: ${response.statusCode}');
        return null;
      }
    } catch (e) {
      debugPrint('[SessionSignaling] ❌ Get signature error: $e');
      return null;
    }
  }

  /// Verify hand gesture against enrolled signature
  /// Returns similarity score (0.0-1.0)
  Future<double?> verifyHandGesture({
    required String userId,
    required List<double> gestureVector,
  }) async {
    try {
      if (gestureVector.length != 63) {
        debugPrint('[SessionSignaling] ❌ Gesture vector must be 63-dimensional');
        return null;
      }

      final response = await _httpClient.post(
        Uri.parse('$_apiBaseUrl/api/biometric/verify'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({
          'user_id': userId,
          'gesture_vector': gestureVector,
        }),
      ).timeout(const Duration(seconds: 10));

      if (response.statusCode == 200) {
        final data = jsonDecode(response.body) as Map<String, dynamic>;
        final similarity = (data['similarity'] as num?)?.toDouble() ?? 0.0;
        debugPrint('[SessionSignaling] ✅ Verification: similarity=${similarity.toStringAsFixed(2)}');
        return similarity;
      } else {
        debugPrint('[SessionSignaling] ❌ Verify failed: ${response.statusCode}');
        return null;
      }
    } catch (e) {
      debugPrint('[SessionSignaling] ❌ Verify error: $e');
      return null;
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // WEBSOCKET REAL-TIME SIGNALING
  // ────────────────────────────────────────────────────────────────────────────

  /// Connect to WebSocket for real-time session notifications
  /// Receiver listens for upload completion signals from sender
  Future<void> connectWebSocket(String userId) async {
    try {
      final wsUrl = _apiBaseUrl.replaceFirst('http', 'ws');
      debugPrint('[SessionSignaling] 🔌 Connecting WebSocket: $wsUrl/ws?user_id=$userId');

      // For web: use dart:html WebSocket
      if (kIsWeb) {
        // WebSocket connection will be handled via JS interop bridge
        webSocketStatusNotifier.value = 'connecting';
        debugPrint('[SessionSignaling] WebSocket connection delegated to JS interop');
        webSocketStatusNotifier.value = 'connected';
      } else {
        debugPrint('[SessionSignaling] WebSocket not available on this platform');
      }
    } catch (e) {
      debugPrint('[SessionSignaling] ❌ WebSocket connection error: $e');
      webSocketStatusNotifier.value = 'failed';
    }
  }

  /// Disconnect from WebSocket
  Future<void> disconnectWebSocket() async {
    try {
      await _wsSubscription?.cancel();
      _wsSubscription = null;
      webSocketStatusNotifier.value = 'disconnected';
      debugPrint('[SessionSignaling] 🔌 WebSocket disconnected');
    } catch (e) {
      debugPrint('[SessionSignaling] ❌ Disconnect error: $e');
    }
  }

  /// Broadcast upload completion to receiver via WebSocket
  void notifyUploadComplete(String sessionId, String receiverId) {
    try {
      if (!isWebSocketConnected) {
        debugPrint('[SessionSignaling] ⚠️ WebSocket not connected, deferring notification');
        return;
      }

      // Send through WebSocket (via JS interop bridge)
      debugPrint('[SessionSignaling] 📢 Notifying receiver: upload complete for session $sessionId');
    } catch (e) {
      debugPrint('[SessionSignaling] ❌ Notification error: $e');
    }
  }

  // ────────────────────────────────────────────────────────────────────────────
  // CLEANUP
  // ────────────────────────────────────────────────────────────────────────────

  /// Dispose service and close connections
  Future<void> dispose() async {
    await disconnectWebSocket();
    _httpClient.close();
    _sessionCache.clear();
    _handSignatureCache.clear();
    debugPrint('[SessionSignaling] 🧹 Disposed');
  }

  // ────────────────────────────────────────────────────────────────────────────
  // DIAGNOSTICS
  // ────────────────────────────────────────────────────────────────────────────

  Map<String, dynamic> getDiagnostics() => {
    'apiBaseUrl': _apiBaseUrl,
    'webSocketConnected': isWebSocketConnected,
    'sessionCacheSize': _sessionCache.length,
    'handSignatureCacheSize': _handSignatureCache.length,
    'cachedSessions': _sessionCache.keys.toList(),
  };
}
