// ignore_for_file: avoid_web_libraries_in_flutter

import 'dart:html' as html;
import 'package:flutter/foundation.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// EnvConfig — Central Environment & Backend Endpoint Configuration
/// ─────────────────────────────────────────────────────────────────────────────

class EnvConfig {
  static const String _defaultLocalApi = 'http://localhost:5000';
  static const String _defaultProdApi = 'https://airisdrop.web.app';

  /// Returns active API Base URL.
  /// On Web: dynamically checks window.location.origin, fallback to prod or localhost.
  static String get apiBaseUrl {
    if (kIsWeb) {
      try {
        final origin = html.window.location.origin;
        if (origin.contains('localhost') || origin.contains('127.0.0.1')) {
          return 'http://localhost:5000';
        } else if (origin.isNotEmpty && origin != 'null') {
          return origin;
        }
      } catch (_) {}
      return _defaultProdApi;
    }
    return _defaultLocalApi;
  }

  /// List of candidate backend URLs for fallback health checking
  static List<String> get candidateBackendUrls {
    final urls = <String>[];
    if (kIsWeb) {
      try {
        final origin = html.window.location.origin;
        if (origin.isNotEmpty && origin != 'null') {
          urls.add(origin);
        }
        if (origin.contains('localhost') || origin.contains('127.0.0.1')) {
          urls.add('http://localhost:5000');
          urls.add('http://127.0.0.1:5000');
        }
      } catch (_) {}
    } else {
      urls.add('http://localhost:5000');
      urls.add('http://127.0.0.1:5000');
      urls.add('https://airisdrop.web.app');
    }
    return urls.toSet().toList();
  }
}
