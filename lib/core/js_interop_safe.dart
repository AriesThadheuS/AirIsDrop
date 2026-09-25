// ignore_for_file: unnecessary_cast, unused_import
// Conditional import for platform-specific JS interop
import 'js_interop_safe_web.dart'
    if (dart.library.io) 'js_interop_safe_mobile.dart';

import 'package:flutter/foundation.dart';
import '../core/normalization.dart';

/// Safe JS Interop Utilities for MediaPipe Web SDK
///
/// Provides defensive conversion from JS objects/arrays to Dart types
/// using platform-specific implementation.

/// Binds MediaPipe JS callback to Dart via window.onMediaPipeResults
/// Call this once during app initialization to wire JS → Dart bridge
/// CULPRIT 3 FIX: Wrapped in try-catch to prevent unhandled Zone errors
void bindMediaPipeToDart(Function(List<Landmark3D>) onLandmarksParsed) {
  try {
    // Platform-specific implementation in js_interop_safe_web.dart / _mobile.dart
    _bindMediaPipeToDartImpl(onLandmarksParsed);
  } catch (e, stack) {
    debugPrint('[JSInterop] ❌ bindMediaPipeToDart failed: $e');
    debugPrint('[JSInterop] Stack: $stack');
  }
}

@pragma('vm:entry-point')
void _bindMediaPipeToDartImpl(Function(List<Landmark3D>) onLandmarksParsed) {
  throw UnimplementedError('Platform-specific implementation required');
}

/// Safe conversion from MediaPipe JS results to Dart `List<Landmark3D>`
/// Handles MediaPipe's multiHandLandmarks structure: results.multiHandLandmarks[0][landmarkIndex]
List<Landmark3D> safeLandmarksFromJS(dynamic jsResults) {
  try {
    return _safeLandmarksFromJSImpl(jsResults);
  } catch (e, stack) {
    debugPrint('[JSInterop] ❌ safeLandmarksFromJS failed: $e');
    debugPrint('[JSInterop] Stack: $stack');
    return <Landmark3D>[];
  }
}

@pragma('vm:entry-point')
List<Landmark3D> _safeLandmarksFromJSImpl(dynamic jsResults) {
  throw UnimplementedError('Platform-specific implementation required');
}

/// Safe conversion from JS object to Dart `Map<String, dynamic>`
/// Handles JS object document data from web SDK
Map<String, dynamic> safeMapFromJS(dynamic jsObject) {
  try {
    return _safeMapFromJSImpl(jsObject);
  } catch (e, stack) {
    debugPrint('[JSInterop] ❌ safeMapFromJS failed: $e');
    debugPrint('[JSInterop] Stack: $stack');
    return <String, dynamic>{};
  }
}

@pragma('vm:entry-point')
Map<String, dynamic> _safeMapFromJSImpl(dynamic jsObject) {
  if (jsObject == null) return <String, dynamic>{};
  
  // If already a Dart Map, validate and return
  if (jsObject is Map) {
    return Map<String, dynamic>.from(jsObject as Map<dynamic, dynamic>);
  }
  
  return <String, dynamic>{};
}

/// Safe extraction of nested map from dynamic source
Map<String, dynamic>? safeNestedMap(dynamic source, String key) {
  try {
    if (source is Map) {
      final value = source[key];
      if (value is Map) {
        return Map<String, dynamic>.from(value as Map<dynamic, dynamic>);
      }
    }
    return null;
  } catch (e) {
    debugPrint('[JSInterop] ❌ safeNestedMap failed: $e');
    return null;
  }
}

/// Safe extraction of list from dynamic source
List<dynamic> safeListFromJS(dynamic source, String key) {
  try {
    if (source is Map) {
      final value = source[key];
      if (value is List) {
        return List<dynamic>.from(value);
      }
    }
    return <dynamic>[];
  } catch (e) {
    debugPrint('[JSInterop] ❌ safeListFromJS failed: $e');
    return <dynamic>[];
  }
}

/// Safe string extraction
String safeStringFromJS(dynamic source, String key, {String fallback = ''}) {
  try {
    if (source is Map) {
      final value = source[key];
      if (value is String) return value;
      if (value != null) return value.toString();
    }
    return fallback;
  } catch (e) {
    return fallback;
  }
}

/// Safe int extraction
int safeIntFromJS(dynamic source, String key, {int fallback = 0}) {
  try {
    if (source is Map) {
      final value = source[key];
      if (value is int) return value;
      if (value is double) return value.toInt();
      if (value is num) return value.toInt();
      if (value is String) return int.tryParse(value) ?? fallback;
    }
    return fallback;
  } catch (e) {
    return fallback;
  }
}

/// Safe double extraction
double safeDoubleFromJS(dynamic source, String key, {double fallback = 0.0}) {
  try {
    if (source is Map) {
      final value = source[key];
      if (value is double) return value;
      if (value is int) return value.toDouble();
      if (value is num) return value.toDouble();
      if (value is String) return double.tryParse(value) ?? fallback;
    }
    return fallback;
  } catch (e) {
    return fallback;
  }
}

/// Safe DateTime extraction from Timestamp or ISO string
DateTime? safeDateTimeFromJS(dynamic source, String key) {
  try {
    if (source is Map) {
      final value = source[key];
      if (value == null) return null;
      // Handle Timestamp objects (seconds/nanoseconds format)
      if (value is Map && value.containsKey('seconds')) {
        return DateTime.fromMillisecondsSinceEpoch(
          ((value['seconds'] as num?)?.toInt() ?? 0) * 1000 +
          ((value['nanoseconds'] as num?)?.toInt() ?? 0) ~/ 1000000,
        );
      }
      // Handle ISO string
      if (value is String) {
        return DateTime.tryParse(value);
      }
    }
    return null;
  } catch (e) {
    return null;
  }
}

/// MediaPipe Results callback wrapper
/// Use this when receiving landmarks from MediaPipe JS
typedef MediaPipeLandmarkCallback = void Function(List<Landmark3D> landmarks);

/// Creates a safe callback that converts JS landmarks to Dart Landmark3D list
Function getSafeMediaPipeCallback(MediaPipeLandmarkCallback dartCallback) {
  try {
    return _getSafeMediaPipeCallbackImpl(dartCallback);
  } catch (e, stack) {
    debugPrint('[JSInterop] ❌ getSafeMediaPipeCallback failed: $e');
    debugPrint('[JSInterop] Stack: $stack');
    return () {};
  }
}

@pragma('vm:entry-point')
Function _getSafeMediaPipeCallbackImpl(MediaPipeLandmarkCallback dartCallback) {
  throw UnimplementedError('Platform-specific implementation required');
}

/// Generic JS document data extractor (web-safe)
Map<String, dynamic> extractDocData(dynamic docSnapshot) {
  try {
    if (docSnapshot == null) return <String, dynamic>{};
    
    // Try standard Dart path first
    if (docSnapshot is Map) {
      return Map<String, dynamic>.from(docSnapshot as Map<dynamic, dynamic>);
    }
    
    return <String, dynamic>{};
  } catch (e) {
    debugPrint('[JSInterop] Doc data extraction failed: $e');
    return <String, dynamic>{};
  }
}

/// Check if JS object exists and is truthy
bool jsTruthy(dynamic jsObject) {
  if (jsObject == null) return false;
  if (jsObject is bool) return jsObject;
  if (jsObject is num) return jsObject != 0;
  if (jsObject is String) return jsObject.isNotEmpty;
  if (jsObject is List) return jsObject.isNotEmpty;
  if (jsObject is Map) return jsObject.isNotEmpty;
  return true; // Objects are truthy
}