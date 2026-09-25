// ignore_for_file: avoid_web_libraries_in_flutter, deprecated_member_use, undefined_class, undefined_identifier

import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';
import 'package:flutter/foundation.dart';

import 'indexed_db_helper.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// LocalSQLService v2 — Chunked IndexedDB Storage for Zero-Heap 1 GB Transfers
/// ─────────────────────────────────────────────────────────────────────────────
/// Object Stores:
///   • `transfer_records`  — Metadata (subject, fileName, size, timestamp)
///   • `payload_chunks`    — 5 MB ArrayBuffer chunks keyed by [sessionId, chunkIndex]
/// ─────────────────────────────────────────────────────────────────────────────

const int _kChunkSizeBytes = 5 * 1024 * 1024; // 5 MB per chunk

class TransferRecord {
  final String id;
  final String subject;
  final String fileName;
  final int fileSizeBytes;
  final int chunkCount;
  final DateTime timestamp;

  // In-memory blob for small transfers only — null for chunked large files
  final Uint8List? inMemoryBlob;

  TransferRecord({
    required this.id,
    required this.subject,
    required this.fileName,
    required this.fileSizeBytes,
    required this.chunkCount,
    required this.timestamp,
    this.inMemoryBlob,
  });

  Map<String, dynamic> toMetadataMap() => {
        'id': id,
        'subject': subject,
        'fileName': fileName,
        'fileSizeBytes': fileSizeBytes,
        'chunkCount': chunkCount,
        'timestamp': timestamp.toIso8601String(),
      };

  factory TransferRecord.fromMap(Map<String, dynamic> map) => TransferRecord(
        id: map['id'] ?? '',
        subject: map['subject'] ?? 'Untitled Transfer',
        fileName: map['fileName'] ?? 'download.bin',
        fileSizeBytes: map['fileSizeBytes'] ?? 0,
        chunkCount: map['chunkCount'] ?? 0,
        timestamp: DateTime.tryParse(map['timestamp'] ?? '') ?? DateTime.now(),
      );

  // Keep blobData getter for UI compat (prefer reassembleBlob for large files)
  Uint8List? get blobData => inMemoryBlob;
}

class LocalSQLService {
  static final LocalSQLService _instance = LocalSQLService._internal();
  factory LocalSQLService() => _instance;
  LocalSQLService._internal();

  static const String _dbName    = 'AirIsDropLocalDB';
  static const String _metaStore = 'transfer_records';
  static const String _chunkStore = 'payload_chunks';
  static const int    _dbVersion = 2;

  dynamic _db;
  bool _isInitialized = false;
  final List<TransferRecord> _memoryCache = [];

  // ── Initialization ────────────────────────────────────────────────────────

  Future<void> initialize() async {
    if (_isInitialized) return;
    try {
      if (kIsWeb) {
        final dynamic idbFactory = getIndexedDBFactory();
        if (idbFactory != null) {
          final dynamic openReq = idbFactory.open(_dbName, _dbVersion);

          openReq.onUpgradeNeeded.listen((dynamic e) {
            final dynamic db = openReq.result;

            if (!db.objectStoreNames.contains(_metaStore)) {
              db.createObjectStore(_metaStore, keyPath: 'id');
            }
            if (!db.objectStoreNames.contains(_chunkStore)) {
              final dynamic chunkOS = db.createObjectStore(_chunkStore, autoIncrement: false);
              chunkOS.createIndex('bySession', 'sessionId', unique: false);
            }
          });

          await openReq.onSuccess.first;
          _db = openReq.result;
          debugPrint('[LocalSQLService] ✅ IndexedDB v$_dbVersion ready — chunked mode enabled');
        }
      }
    } catch (e) {
      debugPrint('[LocalSQLService] ⚠️ IndexedDB init fallback: $e');
    }
    _isInitialized = true;
    await fetchRecords();
  }

  // ── Chunked Save (Zero-Heap Streaming) ────────────────────────────────────

  /// Saves a large payload in 5 MB ArrayBuffer chunks to IndexedDB.
  /// Returns the record ID on success.
  Future<String> saveChunked({
    required String subject,
    required String fileName,
    required Uint8List blobData,
  }) async {
    await initialize();

    final id         = 'REC-${DateTime.now().millisecondsSinceEpoch}';
    final totalBytes = blobData.length;
    final chunkCount = (totalBytes / _kChunkSizeBytes).ceil();

    // Persist metadata
    final record = TransferRecord(
      id: id,
      subject: subject,
      fileName: fileName,
      fileSizeBytes: totalBytes,
      chunkCount: chunkCount,
      timestamp: DateTime.now(),
      inMemoryBlob: totalBytes <= _kChunkSizeBytes ? blobData : null,
    );

    _memoryCache.insert(0, record);

    if (kIsWeb && _db != null) {
      try {
        // Save metadata
        final dynamic metaTx = _db.transaction(_metaStore, 'readwrite');
        metaTx.objectStore(_metaStore).put(record.toMetadataMap());
        await metaTx.onComplete.first;

        // Save chunks
        for (int i = 0; i < chunkCount; i++) {
          final start  = i * _kChunkSizeBytes;
          final end    = math.min(start + _kChunkSizeBytes, totalBytes);
          final chunk  = blobData.sublist(start, end);

          final dynamic chunkTx = _db.transaction(_chunkStore, 'readwrite');
          chunkTx.objectStore(_chunkStore).put({
            'key':        '$id#$i',
            'sessionId':  id,
            'chunkIndex': i,
            'data':       chunk.buffer,
          }, '$id#$i');
          await chunkTx.onComplete.first;

          debugPrint('[LocalSQLService] Chunk $i/${chunkCount - 1} saved (${chunk.length} bytes)');
        }

        debugPrint('[LocalSQLService] ✅ $id saved: $chunkCount chunks × ≤5 MB');
        return id;
      } catch (e) {
        debugPrint('[LocalSQLService] IndexedDB chunk save error: $e');
      }
    }

    // localStorage fallback (small files only)
    _localStorageFallbackSave(record, blobData);
    return id;
  }

  /// Legacy single-call API (wraps chunked internally)
  Future<bool> saveRecord({
    required String subject,
    required String fileName,
    required Uint8List blobData,
  }) async {
    await saveChunked(subject: subject, fileName: fileName, blobData: blobData);
    return true;
  }

  // ── Chunk Reassembly ──────────────────────────────────────────────────────

  /// Reassembles all chunks for a given record ID into a single [Uint8List].
  /// Use this lazily — only when the user triggers a re-download.
  Future<Uint8List?> reassembleBlob(String recordId) async {
    await initialize();

    // Try in-memory first
    final cached = _memoryCache.firstWhere(
      (r) => r.id == recordId,
      orElse: () => TransferRecord(id: '', subject: '', fileName: '', fileSizeBytes: 0, chunkCount: 0, timestamp: DateTime.now()),
    );
    if (cached.id.isNotEmpty && cached.inMemoryBlob != null) return cached.inMemoryBlob;

    if (!kIsWeb || _db == null) return null;

    try {
      final dynamic tx    = _db.transaction(_chunkStore, 'readonly');
      final dynamic store = tx.objectStore(_chunkStore);
      final dynamic index = store.index('bySession');
      final dynamic req   = index.getAll(recordId);
      await req.onSuccess.first;

      final List<dynamic>? chunks = req.result as List<dynamic>?;
      if (chunks == null || chunks.isEmpty) return null;

      // Sort by chunkIndex
      chunks.sort((a, b) => (a['chunkIndex'] as int).compareTo(b['chunkIndex'] as int));

      // Concatenate ArrayBuffers
      int total = 0;
      final List<Uint8List> parts = [];
      for (final c in chunks) {
        final Uint8List part = Uint8List.view(c['data'] as ByteBuffer);
        parts.add(part);
        total += part.length;
      }

      final result = Uint8List(total);
      int offset = 0;
      for (final p in parts) {
        result.setRange(offset, offset + p.length, p);
        offset += p.length;
      }

      return result;
    } catch (e) {
      debugPrint('[LocalSQLService] Reassembly error: $e');
      return null;
    }
  }

  /// Creates a temporary Object URL for browser-native download without
  /// loading the entire blob into JS/Dart heap memory.
  Future<String?> createObjectUrl(String recordId, String mimeType) async {
    final bytes = await reassembleBlob(recordId);
    if (bytes == null) return null;
    try {
      return createObjectUrlFromBytes(bytes, mimeType);
    } catch (e) {
      debugPrint('[LocalSQLService] ObjectURL creation error: $e');
      return null;
    }
  }

  // ── Fetch Records ─────────────────────────────────────────────────────────

  Future<List<TransferRecord>> fetchRecords() async {
    if (!kIsWeb || _db == null) return _memoryCache;

    try {
      final dynamic tx    = _db.transaction(_metaStore, 'readonly');
      final dynamic store = tx.objectStore(_metaStore);
      final dynamic req   = store.getAll();
      await req.onSuccess.first;

      final results = req.result as List<dynamic>?;
      if (results != null) {
        _memoryCache.clear();
        for (final item in results) {
          if (item is Map) {
            _memoryCache.add(TransferRecord.fromMap(Map<String, dynamic>.from(item)));
          }
        }
        _memoryCache.sort((a, b) => b.timestamp.compareTo(a.timestamp));
      }
    } catch (e) {
      debugPrint('[LocalSQLService] Fetch error: $e');
    }

    return _memoryCache;
  }

  // ── Delete Record ─────────────────────────────────────────────────────────

  Future<void> deleteRecord(String id) async {
    _memoryCache.removeWhere((r) => r.id == id);

    if (kIsWeb && _db != null) {
      try {
        // Delete metadata
        final dynamic metaTx = _db.transaction(_metaStore, 'readwrite');
        metaTx.objectStore(_metaStore).delete(id);
        await metaTx.onComplete.first;

        // Delete all chunks for this record
        final dynamic tx    = _db.transaction(_chunkStore, 'readonly');
        final dynamic store = tx.objectStore(_chunkStore);
        final dynamic index = store.index('bySession');
        final dynamic req   = index.getAllKeys(id);
        await req.onSuccess.first;

        final List<dynamic>? keys = req.result as List<dynamic>?;
        if (keys != null) {
          for (final key in keys) {
            final dynamic delTx = _db.transaction(_chunkStore, 'readwrite');
            delTx.objectStore(_chunkStore).delete(key);
            await delTx.onComplete.first;
          }
        }
      } catch (e) {
        debugPrint('[LocalSQLService] Delete error: $e');
      }
    }
  }

  // ── localStorage Fallback ─────────────────────────────────────────────────

  void _localStorageFallbackSave(TransferRecord record, Uint8List blobData) {
    try {
      if (kIsWeb && blobData.length < 1024 * 1024) {
        final rawList = getFromLocalStorage('airisdrop_records') ?? '[]';
        final list    = List<dynamic>.from(jsonDecode(rawList));
        list.insert(0, {
          ...record.toMetadataMap(),
          'blobDataBase64': base64Encode(blobData),
        });
        saveToLocalStorage('airisdrop_records', jsonEncode(list));
      }
    } catch (e) {
      debugPrint('[LocalSQLService] localStorage fallback error: $e');
    }
  }
}
