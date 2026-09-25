// Conditional export: picks the right implementation at compile time
export 'file_downloader_web.dart' if (dart.library.io) 'file_downloader_stub.dart';

import 'package:flutter/foundation.dart';

/// Abstract interface for file downloading
abstract class FileDownloader {
  Future<void> downloadFile(Uint8List bytes, String fileName);
}

/// Singleton accessor - initialized by platform-specific implementation
FileDownloader? _fileDownloaderInstance;
FileDownloader get fileDownloader => _fileDownloaderInstance ??= createFileDownloader();

/// Convenience top-level function
Future<void> downloadFile(Uint8List bytes, String fileName) async {
  await fileDownloader.downloadFile(bytes, fileName);
}

/// This function is overridden by platform-specific files via conditional export
FileDownloader createFileDownloader() => StubFileDownloader();

/// Stub implementation for native platforms (Android, iOS, Desktop)
class StubFileDownloader implements FileDownloader {
  @override
  Future<void> downloadFile(Uint8List bytes, String fileName) async {
    debugPrint('[FileDownloader] Native: File "$fileName" (${bytes.length} bytes) ready in memory.');
  }
}