import 'package:flutter/foundation.dart';
import '../core/services/local_sql_service.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// LocalVaultService — Dedicated Storage Layer
/// Parity adapter for Dexie.js (Web IndexedDB) & SQLite / Local Vault (Android)
/// ─────────────────────────────────────────────────────────────────────────────
class LocalVaultService {
  static final LocalVaultService _instance = LocalVaultService._internal();
  factory LocalVaultService() => _instance;
  LocalVaultService._internal();

  final LocalSQLService _sqlService = LocalSQLService();

  Future<void> initializeVault() async {
    debugPrint('[LocalVaultService] 💾 Initializing dual storage vault layer');
    await _sqlService.initialize();
  }

  /// Save payload chunk into vault
  Future<String> savePayload({
    required String subject,
    required String fileName,
    required Uint8List bytes,
  }) async {
    return await _sqlService.saveChunked(
      subject: subject,
      fileName: fileName,
      blobData: bytes,
    );
  }

  /// Reassemble payload from vault
  Future<Uint8List?> fetchPayload(String recordId) async {
    return await _sqlService.reassembleBlob(recordId);
  }

  /// List all local vault transfer records
  Future<List<TransferRecord>> getTransferHistory() async {
    return await _sqlService.fetchRecords();
  }

  /// Purge record from local vault
  Future<void> deleteTransfer(String id) async {
    await _sqlService.deleteRecord(id);
  }
}
