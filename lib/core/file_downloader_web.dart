// ignore_for_file: avoid_web_libraries_in_flutter, deprecated_member_use

import 'dart:html' as html;
import 'package:flutter/foundation.dart';

import 'file_downloader.dart';

/// Web-specific implementation of [FileDownloader] using `dart:html`.
class _WebFileDownloader implements FileDownloader {
  @override
  Future<void> downloadFile(Uint8List bytes, String fileName) async {
    try {
      final blob = html.Blob([bytes]);
      final url = html.Url.createObjectUrlFromBlob(blob);
      final anchor = html.AnchorElement(href: url)
        ..setAttribute('download', fileName)
        ..style.display = 'none';
      html.document.body?.append(anchor);
      anchor.click();
      anchor.remove();
      html.Url.revokeObjectUrl(url);
    } catch (e) {
      debugPrint('[FileDownloader] Web download error: $e');
    }
  }
}

/// Override the factory to use web implementation.
@pragma('vm:entry-point')
FileDownloader createFileDownloader() => _WebFileDownloader();