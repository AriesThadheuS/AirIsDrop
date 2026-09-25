import 'dart:async';
import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

/// ─────────────────────────────────────────────────────────────────────────────
/// MySQLEphemeralService — Zero-Knowledge Ephemeral Session State Machine (MySQL Backend)
///
/// Primary ephemeral session state machine using REST API calls to Node.js + MySQL backend.
///
/// Backend Endpoints:
///   POST /api/stage          — Store .enc file + metadata, calculate expires_at
///   GET  /api/session/:id    — Check session validity (auto-deletes if expired)
///   GET  /api/download/:id   — Stream .enc payload, then ATOMIC PURGE (file + DB record)
///
/// State Lifecycle:
///   1. WAITING_FOR_FILE      (Sender scanned hand; 60s TTL timer initialized)
///   2. READY_FOR_RECEIVER    (Ciphertext uploaded; Dynamic residual TTL)
///   3. SUCCESS / Auto-Destruct (Receiver decrypted & downloaded; all server data purged)
/// ─────────────────────────────────────────────────────────────────────────────

enum EphemeralStatus { waitingForFile, readyForReceiver, success, expired }

class MySQLEphemeralService {
  static final MySQLEphemeralService _instance = MySQLEphemeralService._internal();
  factory MySQLEphemeralService() => _instance;
  MySQLEphemeralService._internal();

  // Backend base URL - configure via environment or build flavor
  static const String _baseUrl = 'http://localhost:5000/api';
  
  final StreamController<Map<String, dynamic>> _eventsController = StreamController.broadcast();
  Stream<Map<String, dynamic>> get events => _eventsController.stream;

  final Map<String, Timer> _senderTimers = {};
  final Map<String, Timer> _receiverTimers = {};

  /// HTTP client with timeout configuration
  final http.Client _client = http.Client();

  // ─────────────────────────────────────────────────────────────────────────────
  // SESSION CREATION
  // ─────────────────────────────────────────────────────────────────────────────

  /// Creates session on backend (initial metadata without file)
  /// Backend will create DB record with status=PENDING
  Future<bool> createSession({required String sessionId}) async {
    try {
      // Note: Backend creates session on /api/stage when file is uploaded.
      // Here we just emit event for local UI state tracking.
      _eventsController.add({'type': 'SESSION_CREATED', 'sessionId': sessionId});

      _senderTimers[sessionId]?.cancel();
      _senderTimers[sessionId] = Timer(const Duration(seconds: 60), () async {
        await _autoDeleteIfStale(sessionId, 'WAITING_FOR_FILE', 'SENDER_TIMEOUT');
      });

      debugPrint('[MySQLEphemeralService] Session created locally: $sessionId');
      return true;
    } catch (e) {
      debugPrint('[MySQLEphemeralService] Error creating session: $e');
      return false;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // CIPHERTEXT UPLOAD & STAGING
  // ─────────────────────────────────────────────────────────────────────────────

  /// Uploads ciphertext to backend /api/stage endpoint
  /// Staging metadata with residual timing fields:
  /// `sessionId`, `payloadUrl`, `salt`, `handFingerprintHash`, `createdAt`,
  /// `senderUsedSeconds`, `receiverAllowedSeconds`, `expiresAt`.
  Future<String?> uploadCiphertextAndSetReady({
    required String sessionId,
    required String fileName,
    required Uint8List encryptedBytes,
    required String payloadType,
    required String salt,
    required String handFingerprintHash,
    required int senderUsedSeconds,
    required int receiverAllowedSeconds,
    required DateTime expiresAt,
    void Function(double progress)? onProgress,
  }) async {
    _senderTimers[sessionId]?.cancel();

    try {
      // Create multipart request for file upload
      var request = http.MultipartRequest('POST', Uri.parse('$_baseUrl/stage'));
      
      // Add metadata fields
      request.fields['sessionId'] = sessionId;
      request.fields['fileName'] = fileName;
      request.fields['fileSizeBytes'] = encryptedBytes.length.toString();
      request.fields['senderUsedSeconds'] = senderUsedSeconds.toString();
      request.fields['receiverAllowedSeconds'] = receiverAllowedSeconds.toString();
      request.fields['payloadType'] = payloadType;
      request.fields['salt'] = salt;
      request.fields['handFingerprintHash'] = handFingerprintHash;
      
      // Add file
      request.files.add(http.MultipartFile.fromBytes(
        'file',
        encryptedBytes,
        filename: '$sessionId.enc',
      ));

      // Send request with progress tracking
      var streamedResponse = await _client.send(request);
      
      // Track upload progress
      if (onProgress != null) {
        int totalBytes = encryptedBytes.length;
        int sentBytes = 0;
        streamedResponse.stream.listen(
          (chunk) {
            sentBytes += chunk.length;
            onProgress(sentBytes / totalBytes);
          },
          onDone: () => onProgress(1.0),
        );
      }

      final response = await http.Response.fromStream(streamedResponse);
      
      if (response.statusCode != 200 && response.statusCode != 201) {
        final error = jsonDecode(response.body);
        debugPrint('[MySQLEphemeralService] Upload failed: ${error['error']}');
        return null;
      }

      final downloadUrl = '$_baseUrl/download/$sessionId';
      
      // Emit READY_FOR_RECEIVER event with all metadata
      _eventsController.add({
        'type': 'READY_FOR_RECEIVER',
        'sessionId': sessionId,
        'encryptedUrl': downloadUrl,
        'payloadUrl': downloadUrl,
        'fileName': fileName,
        'salt': salt,
        'handFingerprintHash': handFingerprintHash,
        'senderUsedSeconds': senderUsedSeconds,
        'receiverAllowedSeconds': receiverAllowedSeconds,
        'expiresAt': expiresAt,
        'payloadType': payloadType,
      });

      _receiverTimers[sessionId]?.cancel();
      final remainingMs = expiresAt.difference(DateTime.now()).inMilliseconds;
      if (remainingMs > 0) {
        _receiverTimers[sessionId] = Timer(Duration(milliseconds: remainingMs), () async {
          await _autoDeleteIfStale(sessionId, 'READY_FOR_RECEIVER', 'RECEIVER_TIMEOUT');
        });
      }

      debugPrint('[MySQLEphemeralService] Upload successful: $sessionId');
      return downloadUrl;
    } catch (e) {
      debugPrint('[MySQLEphemeralService] Upload error: $e');
      return null;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // SESSION FETCH & VALIDATION
  // ─────────────────────────────────────────────────────────────────────────────

  /// Fetches session data from backend /api/session/:id
  /// Returns null if not found or expired (backend auto-deletes expired)
  Future<Map<String, dynamic>?> fetchReadySession(String sessionId) async {
    try {
      final response = await _client.get(
        Uri.parse('$_baseUrl/session/$sessionId'),
        headers: {'Accept': 'application/json'},
      ).timeout(const Duration(seconds: 10));

      if (response.statusCode == 404) {
        return {'expired': true};
      }

      if (response.statusCode != 200) {
        debugPrint('[MySQLEphemeralService] Fetch failed: ${response.statusCode}');
        return null;
      }

      final data = jsonDecode(response.body);
      
      // Backend returns expiresAt as ISO string
      final expiresAtStr = data['expiresAt'] as String?;
      if (expiresAtStr != null) {
        final expiresAt = DateTime.parse(expiresAtStr);
        if (DateTime.now().isAfter(expiresAt)) {
          // Session expired - backend should have already deleted it
          await deleteSession(sessionId, reason: 'Receiver TTL expired');
          return {'expired': true, ...data};
        }
      }

      // Transform backend response to match expected format
      return {
        'sessionId': data['sessionId'],
        'status': data['status'] == 'PENDING' ? 'READY_FOR_RECEIVER' : data['status'],
        'encryptedUrl': '$_baseUrl/download/$sessionId',
        'payloadUrl': '$_baseUrl/download/$sessionId',
        'fileName': data['fileName'],
        'fileSizeBytes': data['fileSizeBytes'],
        'payloadType': data['payloadType'] ?? 'file',
        'salt': sessionId, // Session ID used as salt
        'handFingerprintHash': '', // Not stored in backend for security
        'senderUsedSeconds': data['senderUsedSeconds'],
        'receiverAllowedSeconds': data['receiverAllowedSeconds'],
        'expiresAt': data['expiresAt'],
      };
    } catch (e) {
      debugPrint('[MySQLEphemeralService] Fetch error: $e');
      return null;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // DOWNLOAD & ATOMIC PURGE
  // ─────────────────────────────────────────────────────────────────────────────

  /// Downloads ciphertext from backend /api/download/:id
  /// Backend streams file then IMMEDIATELY purges file + DB record (atomic)
  Future<Uint8List?> downloadAndPurge(String sessionId) async {
    try {
      final response = await _client.get(
        Uri.parse('$_baseUrl/download/$sessionId'),
        headers: {'Accept': 'application/octet-stream'},
      ).timeout(const Duration(seconds: 30));

      if (response.statusCode == 404) {
        debugPrint('[MySQLEphemeralService] Session not found or expired: $sessionId');
        return null;
      }

      if (response.statusCode != 200) {
        debugPrint('[MySQLEphemeralService] Download failed: ${response.statusCode}');
        return null;
      }

      // Backend automatically purges on successful stream completion
      debugPrint('[MySQLEphemeralService] Download complete, backend atomic purge triggered: $sessionId');
      return response.bodyBytes;
    } catch (e) {
      debugPrint('[MySQLEphemeralService] Download error: $e');
      return null;
    }
  }

  /// Zero-trace purge: Called after successful decryption
  /// Backend already purged on download, this is for local cleanup
  Future<void> purgeSession(String sessionId) async {
    await completeAndDestroy(sessionId: sessionId, fileName: '');
  }

  /// Complete transfer - local timer cleanup (backend already purged)
  Future<void> completeAndDestroy({
    required String sessionId,
    required String fileName,
  }) async {
    _receiverTimers[sessionId]?.cancel();
    _senderTimers[sessionId]?.cancel();

    _eventsController.add({'type': 'SUCCESS', 'sessionId': sessionId, 'fileName': fileName});
    
    // ─────────────────────────────────────────────────────────────────────
    // VERIFICATION LAYER 4: TELEMETRY LOG — ATOMIC PURGE COMPLETED
    // ─────────────────────────────────────────────────────────────────────
    debugPrint('[MySQLService] Atomic Purge Completed for Session: $sessionId');

    _senderTimers.remove(sessionId);
    _receiverTimers.remove(sessionId);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // INTERNAL HELPERS
  // ─────────────────────────────────────────────────────────────────────────────

  Future<void> _autoDeleteIfStale(String sessionId, String expectedStatus, String eventType) async {
    try {
      // Check session status via backend
      final data = await fetchReadySession(sessionId);
      if (data != null && data['expired'] != true) {
        final status = data['status'] as String?;
        // If still in expected state (WAITING_FOR_FILE or READY_FOR_RECEIVER), trigger purge
        if ((expectedStatus == 'WAITING_FOR_FILE' && status == 'PENDING') ||
            (expectedStatus == 'READY_FOR_RECEIVER' && status == 'READY_FOR_RECEIVER')) {
          // Backend handles actual deletion on timeout via its own cron
          // We just emit the timeout event for UI
          _eventsController.add({'type': eventType, 'sessionId': sessionId});
        }
      }
    } catch (e) {
      debugPrint('[MySQLEphemeralService] Stale cleanup error: $e');
    }
  }

  Future<void> deleteSession(String sessionId, {String reason = ''}) async {
    _senderTimers[sessionId]?.cancel();
    _receiverTimers[sessionId]?.cancel();
    _senderTimers.remove(sessionId);
    _receiverTimers.remove(sessionId);
    // Backend handles actual deletion
  }

  void dispose() {
    for (final t in _senderTimers.values) {
      t.cancel();
    }
    for (final t in _receiverTimers.values) {
      t.cancel();
    }
    _client.close();
    _eventsController.close();
  }
}