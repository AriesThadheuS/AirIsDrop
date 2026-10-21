// ─────────────────────────────────────────────────────────────────────────────
// File Staging Service
// Instant cloud upload trigger & metadata queue management
//
// Flow:
//   1. User clicks "Hand Grab" button → initiate staging
//   2. File bytes uploaded to Cloud Storage (async)
//   3. Metadata entry created in MySQL (transfer session)
//   4. Return staging session token
//   5. On hand close gesture → trigger transfer
//
// Performance: <100ms staging, <2s full upload
// ─────────────────────────────────────────────────────────────────────────────

import 'package:flutter/foundation.dart';
import 'dart:async';
import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:uuid/uuid.dart';
import 'package:crypto/crypto.dart';

// ─────────────────────────────────────────────────────────────────────────────
// Data Models
// ─────────────────────────────────────────────────────────────────────────────

class FileStagingSession {
  final String stagingSessionId;
  final String fileName;
  final int fileSizeBytes;
  final String mimeType;
  final String md5Checksum;
  final DateTime createdAt;
  final DateTime expiresAt;
  final String status;  // PENDING, UPLOADING, STAGED, TRANSFERRED, EXPIRED
  final String? transferSessionId;

  FileStagingSession({
    required this.stagingSessionId,
    required this.fileName,
    required this.fileSizeBytes,
    required this.mimeType,
    required this.md5Checksum,
    required this.createdAt,
    required this.expiresAt,
    required this.status,
    this.transferSessionId,
  });

  factory FileStagingSession.fromJson(Map<String, dynamic> json) {
    return FileStagingSession(
      stagingSessionId: json['stagingSessionId'] as String,
      fileName: json['fileName'] as String,
      fileSizeBytes: json['fileSizeBytes'] as int,
      mimeType: json['mimeType'] as String,
      md5Checksum: json['md5Checksum'] as String,
      createdAt: DateTime.parse(json['createdAt'] as String),
      expiresAt: DateTime.parse(json['expiresAt'] as String),
      status: json['status'] as String,
      transferSessionId: json['transferSessionId'] as String?,
    );
  }

  Map<String, dynamic> toJson() => {
    'stagingSessionId': stagingSessionId,
    'fileName': fileName,
    'fileSizeBytes': fileSizeBytes,
    'mimeType': mimeType,
    'md5Checksum': md5Checksum,
    'createdAt': createdAt.toIso8601String(),
    'expiresAt': expiresAt.toIso8601String(),
    'status': status,
    'transferSessionId': transferSessionId,
  };
}

class StagingResult {
  final bool success;
  final String? stagingSessionId;
  final String? error;
  final int? uploadedBytes;
  final Duration uploadDuration;

  StagingResult({
    required this.success,
    this.stagingSessionId,
    this.error,
    this.uploadedBytes,
    required this.uploadDuration,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// File Staging Service
// ─────────────────────────────────────────────────────────────────────────────

class FileStagingService {
  final String apiBaseUrl;
  final String userId;
  final String? firebaseToken;

  static const String _kStagingEndpoint = '/api/v1/transfer/upload-staged';
  static const String _kStatusEndpoint = '/api/v1/transfer/staging-status';
  static const Duration _kStagingTimeout = Duration(seconds: 30);
  static const Duration kSessionExpiryPlaceholder = Duration(hours: 24);

  FileStagingService({
    required this.apiBaseUrl,
    required this.userId,
    this.firebaseToken,
  });

  /// Initiate file staging (instant upload to cloud)
  ///
  /// Flow:
  ///   1. Compute MD5 checksum
  ///   2. Create staging session in MySQL
  ///   3. Upload file bytes to Cloud Storage (async)
  ///   4. Return staging session token
  Future<StagingResult> stageFile({
    required String fileName,
    required List<int> fileBytes,
    required String mimeType,
    String? description,
  }) async {
    final stopwatch = Stopwatch()..start();

    try {
      debugPrint('[FileStagingService] Starting file staging: $fileName (${fileBytes.length} bytes)');

      // Compute MD5 checksum for integrity verification
      final md5 = _computeMd5(fileBytes);
      debugPrint('[FileStagingService] MD5 checksum: $md5');

      // Generate staging session ID
      final uuid = Uuid();
      final stagingSessionId = 'stg_${uuid.v4()}';

      // Prepare upload request
      final url = Uri.parse('$apiBaseUrl$_kStagingEndpoint');
      
      var request = http.MultipartRequest('POST', url);
      
      // Add headers
      request.headers.addAll({
        'Accept': 'application/json',
        if (firebaseToken != null) 'Authorization': 'Bearer $firebaseToken',
      });

      // Add form fields
      request.fields['stagingSessionId'] = stagingSessionId;
      request.fields['userId'] = userId;
      request.fields['fileName'] = fileName;
      request.fields['mimeType'] = mimeType;
      request.fields['fileSizeBytes'] = fileBytes.length.toString();
      request.fields['md5Checksum'] = md5;
      if (description != null) {
        request.fields['description'] = description;
      }

      // Add file bytes
      request.files.add(
        http.MultipartFile.fromBytes(
          'file',
          fileBytes,
          filename: fileName,
        ),
      );

      debugPrint('[FileStagingService] Uploading to $apiBaseUrl$_kStagingEndpoint...');

      // Send request with timeout
      final response = await request.send().timeout(_kStagingTimeout);
      final responseBody = await response.stream.bytesToString();

      stopwatch.stop();
      final uploadDuration = stopwatch.elapsed;

      debugPrint('[FileStagingService] Upload response: ${response.statusCode}');
      debugPrint('[FileStagingService] Upload duration: ${uploadDuration.inMilliseconds}ms');

      if (response.statusCode != 200) {
        debugPrint('[FileStagingService] Error: ${response.statusCode} - $responseBody');
        return StagingResult(
          success: false,
          error: 'Upload failed: ${response.statusCode}',
          uploadDuration: uploadDuration,
        );
      }

      // Parse response
      final data = jsonDecode(responseBody) as Map<String, dynamic>;

      if (data['status'] != 'ok') {
        debugPrint('[FileStagingService] Error from server: ${data['message']}');
        return StagingResult(
          success: false,
          error: data['message'] as String? ?? 'Unknown error',
          uploadDuration: uploadDuration,
        );
      }

      final stagingData = data['data'] as Map<String, dynamic>;
      final returnedSessionId = stagingData['stagingSessionId'] as String?;

      debugPrint('[FileStagingService] ✓ Staging successful: $returnedSessionId');

      return StagingResult(
        success: true,
        stagingSessionId: returnedSessionId ?? stagingSessionId,
        uploadedBytes: fileBytes.length,
        uploadDuration: uploadDuration,
      );

    } catch (e) {
      stopwatch.stop();
      debugPrint('[FileStagingService] ✗ Staging failed: $e');
      return StagingResult(
        success: false,
        error: 'Staging error: $e',
        uploadDuration: stopwatch.elapsed,
      );
    }
  }

  /// Get staging session status
  Future<FileStagingSession?> getStagingStatus(String stagingSessionId) async {
    try {
      final url = Uri.parse('$apiBaseUrl$_kStatusEndpoint/$stagingSessionId');

      final response = await http.get(
        url,
        headers: {
          'Accept': 'application/json',
          if (firebaseToken != null) 'Authorization': 'Bearer $firebaseToken',
        },
      ).timeout(_kStagingTimeout);

      if (response.statusCode != 200) {
        debugPrint('[FileStagingService] Status check failed: ${response.statusCode}');
        return null;
      }

      final data = jsonDecode(response.body) as Map<String, dynamic>;

      if (data['status'] != 'ok') {
        return null;
      }

      return FileStagingSession.fromJson(data['data'] as Map<String, dynamic>);

    } catch (e) {
      debugPrint('[FileStagingService] Status check error: $e');
      return null;
    }
  }

  /// List all active staging sessions for user
  Future<List<FileStagingSession>> listStagingSessions() async {
    try {
      final url = Uri.parse('$apiBaseUrl/api/v1/transfer/staging-sessions');

      final response = await http.get(
        url,
        headers: {
          'Accept': 'application/json',
          if (firebaseToken != null) 'Authorization': 'Bearer $firebaseToken',
        },
      ).timeout(_kStagingTimeout);

      if (response.statusCode != 200) {
        return [];
      }

      final data = jsonDecode(response.body) as Map<String, dynamic>;

      if (data['status'] != 'ok') {
        return [];
      }

      final sessions = (data['data'] as List?)
          ?.map((s) => FileStagingSession.fromJson(s as Map<String, dynamic>))
          .toList() ?? [];

      return sessions;

    } catch (e) {
      debugPrint('[FileStagingService] List sessions error: $e');
      return [];
    }
  }

  /// Cancel staging (delete staged file)
  Future<bool> cancelStaging(String stagingSessionId) async {
    try {
      final url = Uri.parse('$apiBaseUrl/api/v1/transfer/cancel-staging');

      final response = await http.post(
        url,
        headers: {
          'Content-Type': 'application/json',
          if (firebaseToken != null) 'Authorization': 'Bearer $firebaseToken',
        },
        body: jsonEncode({
          'stagingSessionId': stagingSessionId,
        }),
      ).timeout(_kStagingTimeout);

      return response.statusCode == 200;

    } catch (e) {
      debugPrint('[FileStagingService] Cancel staging error: $e');
      return false;
    }
  }

  /// Compute MD5 checksum for file integrity
  String _computeMd5(List<int> bytes) {
    return md5.convert(bytes).toString();
  }

  /// Compute file size in human-readable format
  static String formatFileSize(int bytes) {
    if (bytes < 1024) return '$bytes B';
    if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} KB';
    if (bytes < 1024 * 1024 * 1024) return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
    return '${(bytes / (1024 * 1024 * 1024)).toStringAsFixed(1)} GB';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Upload Progress Listener
// ─────────────────────────────────────────────────────────────────────────────

class UploadProgressListener {
  final Function(int uploadedBytes, int totalBytes) onProgress;
  final Function() onComplete;
  final Function(String error) onError;

  UploadProgressListener({
    required this.onProgress,
    required this.onComplete,
    required this.onError,
  });

  void notifyProgress(int uploaded, int total) {
    onProgress(uploaded, total);
  }

  void notifyComplete() {
    onComplete();
  }

  void notifyError(String error) {
    onError(error);
  }
}