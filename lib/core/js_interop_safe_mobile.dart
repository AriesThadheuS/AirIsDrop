// ignore_for_file: unnecessary_cast
import '../core/normalization.dart';

/// Mobile stub for JS interop utilities (no-op implementations)

/// Binds MediaPipe JS callback to Dart - no-op on mobile
void bindMediaPipeToDart(Function(List<Landmark3D>) onLandmarksParsed) {
  // No-op on mobile
}

/// Safe conversion from MediaPipe JS results - returns empty list on mobile
List<Landmark3D> safeLandmarksFromJS(dynamic jsResults) {
  return <Landmark3D>[];
}

/// Safe conversion from JS object to Dart Map - returns empty map on mobile
Map<String, dynamic> safeMapFromJS(dynamic jsObject) {
  if (jsObject == null) return <String, dynamic>{};
  
  if (jsObject is Map) {
    return Map<String, dynamic>.from(jsObject as Map<dynamic, dynamic>);
  }
  
  return <String, dynamic>{};
}

/// Safe extraction of nested map
Map<String, dynamic>? safeNestedMap(dynamic source, String key) {
  if (source is Map) {
    final value = source[key];
    if (value is Map) {
      return Map<String, dynamic>.from(value as Map<dynamic, dynamic>);
    }
  }
  return null;
}

/// Safe extraction of list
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

/// Safe DateTime extraction
DateTime? safeDateTimeFromJS(dynamic source, String key) {
  if (source is Map) {
    final value = source[key];
    if (value == null) return null;
    if (value is Map && value.containsKey('seconds')) {
      return DateTime.fromMillisecondsSinceEpoch(
        ((value['seconds'] as num?)?.toInt() ?? 0) * 1000 +
        ((value['nanoseconds'] as num?)?.toInt() ?? 0) ~/ 1000000,
      );
    }
    if (value is String) {
      return DateTime.tryParse(value);
    }
  }
  return null;
}

typedef MediaPipeLandmarkCallback = void Function(List<Landmark3D> landmarks);

/// Creates a safe callback - no-op on mobile
Function getSafeMediaPipeCallback(MediaPipeLandmarkCallback dartCallback) {
  return () {};
}

/// Generic document data extractor - returns empty map on mobile
Map<String, dynamic> extractDocData(dynamic docSnapshot) {
  if (docSnapshot == null) return <String, dynamic>{};
  
  if (docSnapshot is Map) {
    return Map<String, dynamic>.from(docSnapshot as Map<dynamic, dynamic>);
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
  return true;
}