// ignore_for_file: avoid_web_libraries_in_flutter

import 'dart:async';
import 'package:flutter/foundation.dart';

import 'e2ee_service.dart';
import 'ftp_transfer_engine.dart';
import 'session_signaling_service.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// Sender Orchestrator — End-to-End Pipeline Coordinator
///
/// Orchestrates the complete sender workflow:
/// 1. Hand Grab Gesture Detected
/// 2. Generate ECDH key pair → derive shared AES-256-GCM key
/// 3. Create Cloud MySQL session record
/// 4. Encrypt file bytes using AES-256-GCM
/// 5. Chunk encrypted payload into 256KB FTP chunks (with FEC)
/// 6. Stream chunks with adaptive retry/failover
/// 7. Signal receiver via WebSocket when complete
/// ─────────────────────────────────────────────────────────────────────────────

/// Sender transfer state machine
enum SenderTransferState {
  idle,                // Waiting for hand grab
  keyGeneration,       // Generating ECDH key pair
  sessionCreation,     // Creating MySQL session record
  encryption,          // Encrypting file bytes
  ftpStreaming,        // Uploading FTP chunks
  signaling,           // Notifying receiver
  complete,            // Transfer complete
  failed,              // Transfer failed
}

/// Sender transfer progress model
class SenderTransferProgress {
  final SenderTransferState state;
  final int bytesProcessed;
  final int totalBytes;
  final double progressPercent;
  final String statusMessage;
  final String? sessionId;
  final String? errorReason;

  SenderTransferProgress({
    required this.state,
    required this.bytesProcessed,
    required this.totalBytes,
    required this.progressPercent,
    required this.statusMessage,
    this.sessionId,
    this.errorReason,
  });

  @override
  String toString() => '$state: $progressPercent% ($bytesProcessed / $totalBytes bytes)';
}

/// Sender Orchestrator Service
class SenderOrchestrator {
  static final SenderOrchestrator _instance = SenderOrchestrator._internal();
  factory SenderOrchestrator() => _instance;
  SenderOrchestrator._internal();

  // ── Dependencies ──────────────────────────────────────────────────────────
  final E2EEService _e2ee = E2EEService();
  final FtpTransferEngine _ftp = FtpTransferEngine();
  final SessionSignalingService _signaling = SessionSignalingService();

  // ── State ─────────────────────────────────────────────────────────────────
  SenderTransferState _state = SenderTransferState.idle;
  String? _currentSessionId;
  String? _currentReceiverId;
  int _bytesProcessed = 0;
  int _totalBytes = 0;

  // ── Progress Notifier ─────────────────────────────────────────────────────
  final ValueNotifier<SenderTransferProgress> progressNotifier =
      ValueNotifier<SenderTransferProgress>(
    SenderTransferProgress(
      state: SenderTransferState.idle,
      bytesProcessed: 0,
      totalBytes: 0,
      progressPercent: 0.0,
      statusMessage: 'Ready',
    ),
  );

  SenderTransferState get currentState => _state;
  String? get sessionId => _currentSessionId;

  // ── Getters ───────────────────────────────────────────────────────────────
  FtpTransferEngine get ftpEngine => _ftp;
  SessionSignalingService get signalingService => _signaling;

  // ════════════════════════════════════════════════════════════════════════════
  // INITIALIZATION
  // ════════════════════════════════════════════════════════════════════════════

  void init() {
    _ftp.init(enableFec: true);
    debugPrint('[SenderOrchestrator] ✅ Initialized (FEC enabled, E2EE ready)');
  }

  // ════════════════════════════════════════════════════════════════════════════
  // MAIN TRANSFER PIPELINE (Hand Grab → Complete)
  // ════════════════════════════════════════════════════════════════════════════

  /// Execute complete sender transfer pipeline
  /// Called when hand grab gesture is detected
  Future<bool> executeTransfer({
    required Uint8List fileBytes,
    required String fileName,
    required String senderId,
    required String encKeyHash,
    String? receiverId,
  }) async {
    try {
      // ── PHASE 1: Key Generation ───────────────────────────────────────────
      _setState(SenderTransferState.keyGeneration, 'Generating ephemeral ECDH key pair...');

      final pubKeyB64 = await _e2ee.generateKeyPair();
      if (pubKeyB64 == null) {
        _setFailed('Key pair generation failed');
        return false;
      }

      debugPrint('[SenderOrchestrator] ✅ Key pair generated');

      // ── PHASE 2: Session Creation ─────────────────────────────────────────
      _setState(SenderTransferState.sessionCreation, 'Creating transfer session on Cloud MySQL...');

      final sessionId = await _signaling.createTransferSession(
        senderId: senderId,
        fileName: fileName,
        fileSize: fileBytes.length,
        encKeyHash: encKeyHash,
      );

      if (sessionId == null) {
        _setFailed('Session creation failed');
        return false;
      }

      _currentSessionId = sessionId;
      _currentReceiverId = receiverId;
      _totalBytes = fileBytes.length;

      debugPrint('[SenderOrchestrator] ✅ Session created: $sessionId');

      // ── PHASE 3: Encryption ───────────────────────────────────────────────
      _setState(SenderTransferState.encryption, 'Encrypting file using AES-256-GCM...');

      Uint8List encryptedBytes;
      try {
        encryptedBytes = await _e2ee.encryptBytes(fileBytes);
        debugPrint('[SenderOrchestrator] ✅ Encryption complete: ${fileBytes.length}B → ${encryptedBytes.length}B');
      } catch (e) {
        _setFailed('Encryption failed: $e');
        _e2ee.revokeSession();
        return false;
      }

      // ── PHASE 4: FTP Transfer ─────────────────────────────────────────────
      _setState(SenderTransferState.ftpStreaming, 'Initializing FTP transfer (${_ftp.bondingState.name})...');

      await _ftp.initializeTransfer(
        totalBytes: encryptedBytes.length,
        fileName: fileName,
      );

      // Stream chunks
      bool transferComplete = false;
      int chunkAttempts = 0;
      const maxChunkAttempts = 10000;

      while (!transferComplete && chunkAttempts < maxChunkAttempts) {
        final ok = await _ftp.transmitNextChunk(encryptedBytes);
        if (!ok) {
          // No more chunks to transmit, all chunks queued
          transferComplete = true;
          break;
        }
        chunkAttempts++;

        // Update progress
        _bytesProcessed = (_ftp.totalBytesTransferred).clamp(0, _totalBytes);
        final progressPercent = (_bytesProcessed * 100.0 / _totalBytes).clamp(0.0, 100.0);
        _setState(
          SenderTransferState.ftpStreaming,
          'Uploading chunks... ${_ftp.chunkQueueDepth} queued, ${_ftp.totalChunksInFlight} in-flight',
          progressPercent: progressPercent,
        );

        await Future.delayed(const Duration(milliseconds: 50));
      }

      debugPrint('[SenderOrchestrator] ✅ All chunks queued for transmission');

      // Wait for all chunks to complete
      int waitAttempts = 0;
      const maxWaitAttempts = 1000;

      while (_ftp.chunkQueueDepth > 0 && waitAttempts < maxWaitAttempts) {
        await Future.delayed(const Duration(milliseconds: 100));
        _bytesProcessed = _ftp.totalBytesTransferred.clamp(0, _totalBytes);
        final progressPercent = (_bytesProcessed * 100.0 / _totalBytes).clamp(0.0, 100.0);
        _setState(
          SenderTransferState.ftpStreaming,
          'Uploading... ${_ftp.chunkQueueDepth} queued, ${_ftp.totalChunksInFlight} in-flight (${_ftp.bondingState.name})',
          progressPercent: progressPercent,
        );
        waitAttempts++;
      }

      if (_ftp.chunkQueueDepth > 0) {
        _setFailed('Transfer timeout: chunks did not complete within time limit');
        return false;
      }

      debugPrint('[SenderOrchestrator] ✅ All chunks transmitted successfully');

      // ── PHASE 5: Update Session Status ────────────────────────────────────
      _setState(SenderTransferState.signaling, 'Updating session status and notifying receiver...');

      final statusOk = await _signaling.updateSessionStatus(
        sessionId: sessionId,
        newStatus: TransferSessionStatus.uploaded,
        ftpStoragePath: '/uploads/$sessionId/$fileName',
      );

      if (!statusOk) {
        debugPrint('[SenderOrchestrator] ⚠️ Failed to update session status (non-fatal)');
      }

      // Notify receiver via WebSocket
      if (_currentReceiverId != null) {
        _signaling.notifyUploadComplete(sessionId, _currentReceiverId!);
      }

      // ── CLEANUP ────────────────────────────────────────────────────────
      _e2ee.revokeSession();
      _ftp.dispose();

      _setState(SenderTransferState.complete, 'Transfer complete! ✅', progressPercent: 100.0);
      debugPrint('[SenderOrchestrator] ✅✅✅ TRANSFER COMPLETE ✅✅✅');

      return true;
    } catch (e) {
      _setFailed('Unexpected error: $e');
      _e2ee.revokeSession();
      return false;
    }
  }

  // ════════════════════════════════════════════════════════════════════════════
  // RECEIVER HANDSHAKE (Optional: for two-way exchange)
  // ════════════════════════════════════════════════════════════════════════════

  /// Receive receiver's public key and derive shared AES key
  Future<bool> exchangeKeyWithReceiver(String receiverPubKeyB64) async {
    try {
      final ok = await _e2ee.deriveAESKey(receiverPubKeyB64);
      if (ok) {
        debugPrint('[SenderOrchestrator] ✅ Shared AES key derived with receiver');
        return true;
      }
      return false;
    } catch (e) {
      debugPrint('[SenderOrchestrator] ❌ Key exchange error: $e');
      return false;
    }
  }

  // ════════════════════════════════════════════════════════════════════════════
  // STATE MANAGEMENT
  // ════════════════════════════════════════════════════════════════════════════

  void _setState(
    SenderTransferState newState,
    String statusMessage, {
    double? progressPercent,
  }) {
    _state = newState;
    final percent = progressPercent ?? (_bytesProcessed * 100.0 / (_totalBytes.clamp(1, 999999999)));

    progressNotifier.value = SenderTransferProgress(
      state: newState,
      bytesProcessed: _bytesProcessed,
      totalBytes: _totalBytes,
      progressPercent: percent,
      statusMessage: statusMessage,
      sessionId: _currentSessionId,
    );

    debugPrint('[SenderOrchestrator] 📊 $newState: $statusMessage ($percent%)');
  }

  void _setFailed(String errorReason) {
    _state = SenderTransferState.failed;
    progressNotifier.value = SenderTransferProgress(
      state: SenderTransferState.failed,
      bytesProcessed: _bytesProcessed,
      totalBytes: _totalBytes,
      progressPercent: 0.0,
      statusMessage: 'Transfer failed',
      sessionId: _currentSessionId,
      errorReason: errorReason,
    );
    debugPrint('[SenderOrchestrator] ❌ FAILED: $errorReason');
  }

  // ════════════════════════════════════════════════════════════════════════════
  // CLEANUP
  // ════════════════════════════════════════════════════════════════════════════

  Future<void> dispose() async {
    _e2ee.revokeSession();
    _ftp.dispose();
    await _signaling.dispose();
    debugPrint('[SenderOrchestrator] 🧹 Disposed');
  }

  // ════════════════════════════════════════════════════════════════════════════
  // DIAGNOSTICS
  // ════════════════════════════════════════════════════════════════════════════

  Map<String, dynamic> getDiagnostics() => {
    'state': _state.name,
    'sessionId': _currentSessionId,
    'bytesProcessed': _bytesProcessed,
    'totalBytes': _totalBytes,
    'progressPercent': (_bytesProcessed * 100.0 / (_totalBytes.clamp(1, 999999999))),
    'ftpBondingState': _ftp.bondingState.name,
    'ftpChunkQueueDepth': _ftp.chunkQueueDepth,
    'signalingWebSocketConnected': _signaling.isWebSocketConnected,
  };
}
