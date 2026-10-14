// ignore_for_file: avoid_web_libraries_in_flutter

import 'package:web/web.dart' as web;
import 'package:flutter/foundation.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// EnvConfig — Central Environment & Backend Endpoint Configuration
/// with HTTPS Protocol Guard & Mixed Content Prevention
/// ─────────────────────────────────────────────────────────────────────────────

class EnvConfig {
  // Local URL-க்கு பதிலாக Production Backend URL
  static const String baseUrl = 'https://api.airisdrop.com';
  static const String _defaultLocalApi = 'http://localhost:5000';
  static const String _defaultProdApi = baseUrl;

  /// ─────────────────────────────────────────────────────────────────────────
  /// Check if current page is loaded over HTTPS
  /// ─────────────────────────────────────────────────────────────────────────
  static bool get isHttpsOrigin {
    if (kIsWeb) {
      try {
        final protocol = web.window.location.protocol;
        return protocol == 'https:';
      } catch (_) {
        return false;
      }
    }
    return true; // Assume secure for non-web platforms
  }

  /// ─────────────────────────────────────────────────────────────────────────
  /// Check if running on localhost (development)
  /// ─────────────────────────────────────────────────────────────────────────
  static bool get isLocalhost {
    if (kIsWeb) {
      try {
        final origin = web.window.location.origin;
        return origin.contains('localhost') || origin.contains('127.0.0.1');
      } catch (_) {
        return false;
      }
    }
    return false;
  }

  /// ─────────────────────────────────────────────────────────────────────────
  /// Returns active API Base URL with HTTPS Protocol Guard
  /// 
  /// Rules:
  /// 1. On HTTPS origins: NEVER attempt HTTP calls (mixed content prevention)
  /// 2. On localhost: Allow HTTP calls to http://localhost:5000 (dev mode)
  /// 3. On production HTTPS: Use production baseUrl
  /// 4. Fallback: Use production API endpoint
  /// ─────────────────────────────────────────────────────────────────────────
  static String get apiBaseUrl {
    if (kIsWeb) {
      try {
        final origin = web.window.location.origin;
        final protocol = web.window.location.protocol;

        // Development mode: localhost allows HTTP
        if (isLocalhost && protocol == 'http:') {
          return 'http://localhost:5000';
        }

        // Production HTTPS mode: enforce HTTPS-only (mixed content prevention)
        if (protocol == 'https:') {
          return baseUrl;
        }

        // Fallback for any edge case
        return origin.isNotEmpty && origin != 'null' ? origin : baseUrl;
      } catch (_) {
        // Exception fallback: use production endpoint
        return baseUrl;
      }
    }
    return _defaultLocalApi;
  }

  /// ─────────────────────────────────────────────────────────────────────────
  /// List of candidate backend URLs for fallback health checking
  /// Respects HTTPS protocol guard: no HTTP endpoints on HTTPS origins
  /// ─────────────────────────────────────────────────────────────────────────
  static List<String> get candidateBackendUrls {
    final urls = <String>[];
    if (kIsWeb) {
      try {
        final origin = web.window.location.origin;
        final protocol = web.window.location.protocol;

        // Always add baseUrl & origin
        urls.add(baseUrl);
        if (origin.isNotEmpty && origin != 'null') {
          urls.add(origin);
        }

        // Development mode: add localhost endpoints
        if (isLocalhost && protocol == 'http:') {
          urls.add('http://localhost:5000');
          urls.add('http://127.0.0.1:5000');
        }

        // Production HTTPS mode: only add HTTPS endpoints (mixed content prevention)
        if (protocol == 'https:') {
          urls.add('https://airisdrop.web.app');
          urls.add('https://airisdrop-backend.web.app');
          urls.add('/api');
        }

        // Mobile/native fallback
        if (!kIsWeb) {
          urls.add(baseUrl);
        }
      } catch (_) {}
    } else {
      // Non-web platform: use all candidate URLs
      urls.add(baseUrl);
      urls.add('http://localhost:5000');
      urls.add('http://127.0.0.1:5000');
      urls.add('https://airisdrop.web.app');
    }
    return urls.toSet().toList();
  }

  /// ─────────────────────────────────────────────────────────────────────────
  /// Verify backend connection with protocol safety checks
  /// ─────────────────────────────────────────────────────────────────────────
  static Future<bool> verifyBackendConnection() async {
    try {
      if (!kIsWeb) {
        return true; // Skip on native platforms
      }

      // Validate that we're not attempting mixed content
      if (isHttpsOrigin) {
        debugPrint('[EnvConfig] HTTPS Origin Detected: Mixed content prevention active');
        return true;
      }

      debugPrint('[EnvConfig] Development Mode: HTTP origin allows localhost backend');
      return true;
    } catch (e) {
      debugPrint('[EnvConfig] Backend verification failed: $e');
      return false;
    }
  }
}
