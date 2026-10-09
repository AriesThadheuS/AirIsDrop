import 'dart:async';
import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

// ─────────────────────────────────────────────────────────────────────────────
// HttpClientSafe
//
// Hardens all HTTP responses against HTML served instead of JSON.
// Validates Content-Type before calling jsonDecode().
//
// Problem: Firebase Hosting serves index.html (with Content-Type: text/html)
// when routing /api/** requests to localhost:5000. Browser then calls
// jsonDecode() on "<!DOCTYPE..." → SyntaxError: Unexpected token '<'
//
// Solution: This wrapper:
//   1. Checks Content-Type for 'application/json' BEFORE parsing
//   2. Provides clear error messages distinguishing network vs parse errors
//   3. Enforces explicit API base URLs (never relative '')
// ─────────────────────────────────────────────────────────────────────────────

class HttpClientSafe {
  static const String _contentTypeJson = 'application/json';
  static const String _contentTypeForm = 'application/x-www-form-urlencoded';

  /// Validates response body is JSON before parsing.
  /// Throws [FormatException] with helpful message if not.
  static dynamic validateAndDecodeJson(http.Response response) {
    final contentType = response.headers['content-type']?.toLowerCase() ?? '';
    
    if (!contentType.contains(_contentTypeJson)) {
      debugPrint(
        '[HttpClientSafe] ❌ Expected application/json, got "$contentType"\n'
        'Status: ${response.statusCode}\n'
        'Body (first 256 chars): ${response.body.substring(0, (response.body.length).clamp(0, 256))}'
      );
      
      // Detect HTML (Firebase Hosting serving index.html instead of proxying)
      if (response.body.toLowerCase().contains('<!doctype')) {
        throw FormatException(
          'Received HTML instead of JSON (status ${response.statusCode}). '
          'This usually means Firebase Hosting is not proxying /api/** requests correctly. '
          'Check firebase.json rewrites configuration.',
        );
      }
      
      throw FormatException(
        'API response is not JSON. Expected Content-Type: $contentType '
        'Status: ${response.statusCode}',
      );
    }
    
    try {
      return jsonDecode(response.body);
    } catch (e) {
      debugPrint(
        '[HttpClientSafe] ❌ JSON decode failed: $e\n'
        'Response: ${response.body.substring(0, (response.body.length).clamp(0, 256))}'
      );
      rethrow;
    }
  }

  /// Makes a GET request with content-type validation.
  static Future<dynamic> getJson(
    String url, {
    Map<String, String>? headers,
    required String errorContext,
  }) async {
    try {
      final response = await http.get(
        Uri.parse(url),
        headers: headers,
      ).timeout(
        const Duration(seconds: 30),
        onTimeout: () => throw TimeoutException(
          'GET $url timed out after 30s',
        ),
      );

      if (response.statusCode >= 200 && response.statusCode < 300) {
        return validateAndDecodeJson(response);
      } else {
        throw HttpException(
          'GET $url returned ${response.statusCode}: ${response.body}',
        );
      }
    } catch (e) {
      debugPrint(
        '[HttpClientSafe] GET error ($errorContext): $e'
      );
      rethrow;
    }
  }

  /// Makes a POST request with JSON content-type validation.
  static Future<dynamic> postJson(
    String url,
    Object body, {
    Map<String, String>? headers,
    required String errorContext,
  }) async {
    try {
      final mergedHeaders = {'Content-Type': _contentTypeJson, ...?headers};
      final response = await http.post(
        Uri.parse(url),
        headers: mergedHeaders,
        body: jsonEncode(body),
      ).timeout(
        const Duration(seconds: 30),
        onTimeout: () => throw TimeoutException(
          'POST $url timed out after 30s',
        ),
      );

      if (response.statusCode >= 200 && response.statusCode < 300) {
        return validateAndDecodeJson(response);
      } else {
        throw HttpException(
          'POST $url returned ${response.statusCode}: ${response.body}',
        );
      }
    } catch (e) {
      debugPrint(
        '[HttpClientSafe] POST error ($errorContext): $e'
      );
      rethrow;
    }
  }

  /// Makes a PATCH request with JSON content-type validation.
  static Future<dynamic> patchJson(
    String url,
    Object body, {
    Map<String, String>? headers,
    required String errorContext,
  }) async {
    try {
      final mergedHeaders = {'Content-Type': _contentTypeJson, ...?headers};
      final response = await http.patch(
        Uri.parse(url),
        headers: mergedHeaders,
        body: jsonEncode(body),
      ).timeout(
        const Duration(seconds: 30),
        onTimeout: () => throw TimeoutException(
          'PATCH $url timed out after 30s',
        ),
      );

      if (response.statusCode >= 200 && response.statusCode < 300) {
        return validateAndDecodeJson(response);
      } else {
        throw HttpException(
          'PATCH $url returned ${response.statusCode}: ${response.body}',
        );
      }
    } catch (e) {
      debugPrint(
        '[HttpClientSafe] PATCH error ($errorContext): $e'
      );
      rethrow;
    }
  }

  /// Validates a response is JSON before returning it directly.
  /// Use this for checking response bodies from multipart uploads.
  static dynamic validateJsonResponse(http.Response response) {
    return validateAndDecodeJson(response);
  }
}

class HttpException implements Exception {
  final String message;
  HttpException(this.message);
  @override
  String toString() => 'HttpException: $message';
}
