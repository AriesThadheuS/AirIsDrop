// ignore_for_file: avoid_web_libraries_in_flutter, deprecated_member_use, undefined_method, invalid_runtime_check_with_js_interop_types, unnecessary_cast, dead_code

import 'package:web/web.dart' as web;
import 'package:flutter/foundation.dart';
import 'normalization.dart';
import 'js_interop_bridge.dart';

/// Safe JS Interop Utilities for MediaPipe Web SDK (Web implementation)
///
/// Provides defensive conversion from JS objects/arrays to Dart types
/// using dart:js_util (compatible with Flutter Web).

/// Binds MediaPipe JS callback to Dart via window.onMediaPipeResults
/// Call this once during app initialization to wire JS → Dart bridge
void bindMediaPipeToDart(Function(List<Landmark3D>) onLandmarksParsed) {
  JsUtilCompat.setProperty(jsWindow, 'onMediaPipeResults', 
      JsUtilCompat.allowInterop((dynamic jsResults) {
    final landmarks = safeLandmarksFromJS(jsResults);
    onLandmarksParsed(landmarks);
  }));
}

/// Safe conversion from MediaPipe JS results to Dart `List<Landmark3D>`
/// Handles MediaPipe's multiHandLandmarks structure: results.multiHandLandmarks[0][landmarkIndex]
List<Landmark3D> safeLandmarksFromJS(dynamic jsResults) {
  if (jsResults == null) return <Landmark3D>[];
  
  try {
    // Extract multiHandLandmarks property safely from MediaPipe results object
    dynamic rawHands = jsResults;
    if (JsUtilCompat.hasProperty(jsResults, 'multiHandLandmarks')) {
      rawHands = JsUtilCompat.getProperty(jsResults, 'multiHandLandmarks');
    }
    if (rawHands == null) return <Landmark3D>[];
    
    // Try Dart dartify first
    try {
      final dartified = JsUtilCompat.dartify(rawHands);
      if (dartified is List && dartified.isNotEmpty) {
        final firstHand = dartified.first;
        if (firstHand is List && firstHand.isNotEmpty) {
          return firstHand.map<Landmark3D>((pt) {
            if (pt is Map) {
              return Landmark3D(
                (pt['x'] as num?)?.toDouble() ?? 0.0,
                (pt['y'] as num?)?.toDouble() ?? 0.0,
                (pt['z'] as num?)?.toDouble() ?? 0.0,
              );
            }
            final x = (JsUtilCompat.getProperty(pt, 'x') as num?)?.toDouble() ?? 0.0;
            final y = (JsUtilCompat.getProperty(pt, 'y') as num?)?.toDouble() ?? 0.0;
            final z = (JsUtilCompat.getProperty(pt, 'z') as num?)?.toDouble() ?? 0.0;
            return Landmark3D(x, y, z);
          }).toList();
        }
      }
    } catch (_) {}

    // Fallback: Direct JS Object property access
    final length = (JsUtilCompat.getProperty(rawHands, 'length') as num?)?.toInt() ?? 0;
    if (length > 0) {
      final firstHand = JsUtilCompat.getProperty(rawHands, 0);
      if (firstHand != null) {
        final handLength = (JsUtilCompat.getProperty(firstHand, 'length') as num?)?.toInt() ?? 0;
        if (handLength >= 21) {
          final List<Landmark3D> list = [];
          for (int i = 0; i < 21; i++) {
            final pt = JsUtilCompat.getProperty(firstHand, i);
            final x = (JsUtilCompat.getProperty(pt, 'x') as num?)?.toDouble() ?? 0.0;
            final y = (JsUtilCompat.getProperty(pt, 'y') as num?)?.toDouble() ?? 0.0;
            final z = (JsUtilCompat.getProperty(pt, 'z') as num?)?.toDouble() ?? 0.0;
            list.add(Landmark3D(x, y, z));
          }
          return list;
        }
      }
    }
  } catch (e) {
    debugPrint('[JSInterop] Landmark Extraction Error: $e');
  }
  return <Landmark3D>[];
}

/// Safe conversion from JS object to Dart `Map<String, dynamic>`
/// Handles JS object document data from web SDK
Map<String, dynamic> safeMapFromJS(dynamic jsObject) {
  if (jsObject == null) return <String, dynamic>{};
  
  // If already a Dart Map, validate and return
  if (jsObject is Map) {
    return Map<String, dynamic>.from(jsObject as Map<dynamic, dynamic>);
  }
  
  // If JS object, convert using dartify
  try {
    final dartified = JsUtilCompat.dartify(jsObject);
    if (dartified is Map) {
      return Map<String, dynamic>.from(dartified as Map<dynamic, dynamic>);
    }
  } catch (e) {
    debugPrint('[JSInterop] Failed to dartify map: $e');
  }
  return <String, dynamic>{};
}

/// Safe extraction of nested map from dynamic source
Map<String, dynamic>? safeNestedMap(dynamic source, String key) {
  if (source is Map) {
    final value = source[key];
    if (value is Map) {
      return Map<String, dynamic>.from(value as Map<dynamic, dynamic>);
    }
  }
  return null;
}

/// Safe extraction of list from dynamic source
List<dynamic> safeListFromJS(dynamic source, String key) {
  if (source is Map) {
    final value = source[key];
    if (value is List) {
      return List<dynamic>.from(value);
    }
  }
  return <dynamic>[];
}

/// Safe string extraction
String safeStringFromJS(dynamic source, String key, {String fallback = ''}) {
  if (source is Map) {
    final value = source[key];
    if (value is String) return value;
    if (value != null) return value.toString();
  }
  return fallback;
}

/// Safe int extraction
int safeIntFromJS(dynamic source, String key, {int fallback = 0}) {
  if (source is Map) {
    final value = source[key];
    if (value is int) return value;
    if (value is double) return value.toInt();
    if (value is num) return value.toInt();
    if (value is String) return int.tryParse(value) ?? fallback;
  }
  return fallback;
}

/// Safe double extraction
double safeDoubleFromJS(dynamic source, String key, {double fallback = 0.0}) {
  if (source is Map) {
    final value = source[key];
    if (value is double) return value;
    if (value is int) return value.toDouble();
    if (value is num) return value.toDouble();
    if (value is String) return double.tryParse(value) ?? fallback;
  }
  return fallback;
}

/// Safe DateTime extraction from Timestamp or ISO string
DateTime? safeDateTimeFromJS(dynamic source, String key) {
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
}

/// MediaPipe Results callback wrapper
/// Use this when receiving landmarks from MediaPipe JS
typedef MediaPipeLandmarkCallback = void Function(List<Landmark3D> landmarks);

/// Creates a safe callback that converts JS landmarks to Dart Landmark3D list
Function getSafeMediaPipeCallback(MediaPipeLandmarkCallback dartCallback) {
  return JsUtilCompat.allowInterop((dynamic jsLandmarks) {
    final landmarks = safeLandmarksFromJS(jsLandmarks);
    dartCallback(landmarks);
  });
}

/// Generic JS document data extractor (web-safe)
Map<String, dynamic> extractDocData(dynamic docSnapshot) {
  if (docSnapshot == null) return <String, dynamic>{};
  
  try {
    // Try standard Dart path first
    if (docSnapshot is Map) {
      return Map<String, dynamic>.from(docSnapshot as Map<dynamic, dynamic>);
    }
    
    // Try JS interop path for web
    final data = JsUtilCompat.getProperty(docSnapshot, 'data');
    if (data is Function) {
      final result = JsUtilCompat.callMethod(docSnapshot, 'data', []);
      return safeMapFromJS(result);
    }
    
    // Try direct dartify
    return safeMapFromJS(docSnapshot);
  } catch (e) {
    debugPrint('[JSInterop] Doc data extraction failed: $e');
  }
  return <String, dynamic>{};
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