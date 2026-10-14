// ─────────────────────────────────────────────────────────────────────────────
// JS Interop Compatibility Bridge
// Provides dart:js_util compatibility layer with native web package
// ─────────────────────────────────────────────────────────────────────────────

// ignore_for_file: avoid_web_libraries_in_flutter

import 'package:web/web.dart' as web;
import 'package:flutter/foundation.dart';

/// Compatibility bridge for dart:js_util functionality
class JsUtilCompat {
  /// Check if object has property (replaces js_util.hasProperty)
  static bool hasProperty(dynamic object, String property) {
    if (!kIsWeb || object == null) return false;
    try {
      // Check if property exists using dynamic invocation
      return object[property] != null || object.hasOwnProperty(property) == true;
    } catch (_) {
      return false;
    }
  }

  /// Get property from JS object (replaces js_util.getProperty)
  static T? getProperty<T>(dynamic object, dynamic property) {
    if (!kIsWeb || object == null) return null;
    try {
      final result = object[property];
      return result as T?;
    } catch (_) {
      return null;
    }
  }

  /// Set property on JS object (replaces js_util.setProperty)
  static void setProperty(dynamic object, dynamic property, dynamic value) {
    if (!kIsWeb || object == null) return;
    try {
      object[property] = value;
    } catch (_) {
      // Silently fail
    }
  }

  /// Call method on JS object (replaces js_util.callMethod)
  static T? callMethod<T>(dynamic object, String method, List<dynamic> args) {
    if (!kIsWeb || object == null) return null;
    try {
      final fn = object[method] as Function?;
      if (fn == null) return null;
      final result = Function.apply(fn, args);
      return result as T?;
    } catch (_) {
      return null;
    }
  }

  /// Convert Dart function to JS function (replaces js_util.allowInterop)
  static Function allowInterop(Function dartFunction) {
    return dartFunction;
  }

  /// Create new JS object (replaces js_util.newObject)
  static dynamic newObject() {
    return <String, dynamic>{};
  }

  /// Convert JS Promise to Dart Future (replaces js_util.promiseToFuture)
  static Future<T> promiseToFuture<T>(dynamic promise) async {
    if (promise is Future) return await promise as T;
    return promise as T;
  }

  /// Convert JS value to Dart (replaces js_util.dartify)
  static dynamic dartify(dynamic jsValue) {
    return jsValue;
  }
}

/// Global window object reference
final jsWindow = kIsWeb ? web.window : null;