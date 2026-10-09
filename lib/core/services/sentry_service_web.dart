// ignore_for_file: avoid_web_libraries_in_flutter
// ─────────────────────────────────────────────────────────────────────────────
// sentry_service_web.dart
// Flutter Web JS interop for window error + unhandledrejection listeners.
// Uses dart:js_interop + dart:js_interop_unsafe (Dart 3, dart2js target).
//
// The top-level @JS external function _jsAddEventListener must live at the
// TOP LEVEL (not inside a class) — a @JS annotation on an instance/static
// method inside a class that lacks @JS causes compile error:
//   "Member has a JS interop annotation but the enclosing class does not."
// ─────────────────────────────────────────────────────────────────────────────

import 'dart:js_interop';
import 'dart:js_interop_unsafe';

// ── Top-level @JS binding — MUST be outside any class ────────────────────────
@JS('window.addEventListener')
external void _jsAddEventListener(String type, JSFunction handler);

/// Installs window-level JS error listeners and routes them through the
/// provided Dart callbacks so [SentryService] can forward them to Sentry.
class JsErrorListener {
  JsErrorListener._();

  static void install({
    required void Function(String message, String source, int lineNo)
        onWindowError,
    required void Function(String reason) onUnhandledRejection,
  }) {
    // ── window 'error' ────────────────────────────────────────────────────
    // Catches synchronous JS exceptions, resource load failures, and
    // CanvasKit WebGL context-loss events that bypass Dart's error pipeline.
    _jsAddEventListener(
      'error',
      ((JSObject event) {
        try {
          final message = _strProp(event, 'message');
          final source  = _strProp(event, 'filename');
          final lineNo  = _intProp(event, 'lineno');
          onWindowError(message, source, lineNo);
        } catch (_) {
          // Never let the listener itself throw — would create an error loop.
        }
      }).toJS,
    );

    // ── window 'unhandledrejection' ────────────────────────────────────────
    // Catches failed Promise chains from Web Audio API (ultrasonic pipeline),
    // firebase-js-sdk network calls, and MediaPipe WASM module rejections.
    _jsAddEventListener(
      'unhandledrejection',
      ((JSObject event) {
        try {
          final reason = _reasonStr(event);
          onUnhandledRejection(reason);
        } catch (_) {}
      }).toJS,
    );
  }

  // ── JS interop helpers (dart:js_interop_unsafe) ───────────────────────────

  /// Read a string property from a JS object.
  static String _strProp(JSObject obj, String key) {
    // getProperty<T> is provided by dart:js_interop_unsafe JSObjectUnsafeUtilExtension
    final JSAny? val = obj.getProperty<JSAny?>(key.toJS);
    if (val == null) return '';
    return val.toString();
  }

  /// Read an int property from a JS object.
  static int _intProp(JSObject obj, String key) {
    final JSAny? val = obj.getProperty<JSAny?>(key.toJS);
    if (val == null) return 0;
    return int.tryParse(val.toString()) ?? 0;
  }

  /// Extract a human-readable string from PromiseRejectionEvent.reason.
  /// reason may be a JS Error object (has .message) or a plain string.
  static String _reasonStr(JSObject event) {
    final JSAny? reason = event.getProperty<JSAny?>('reason'.toJS);
    if (reason == null) return 'Unknown rejection reason';

    // Check if reason looks like a JS Error object (has a 'message' property)
    if (reason.typeofEquals('object')) {
      final JSObject reasonObj = reason as JSObject;
      final JSAny? msgVal = reasonObj.getProperty<JSAny?>('message'.toJS);
      if (msgVal != null) return msgVal.toString();
      final JSAny? stackVal = reasonObj.getProperty<JSAny?>('stack'.toJS);
      if (stackVal != null) return stackVal.toString().split('\n').first;
    }

    return reason.toString();
  }
}

// ── Extension to check JS typeof ─────────────────────────────────────────────
// JSAny.typeofEquals is available in dart:js_interop (Dart 3.1+).
// We add a safe fallback extension for older SDK patch versions.
extension _JSAnyTypeCheck on JSAny {
  bool typeofEquals(String type) {
    // typeofEquals is defined on JSAny in dart:js_interop — call it directly.
    // This extension just wraps it with a null-safe try/catch.
    try {
      // The built-in typeofEquals() is from dart:js_interop JSAnyOperatorExtension.
      // If it's not available on this SDK version the catch returns false.
      return (this as dynamic).typeofEquals(type) as bool;
    } catch (_) {
      return false;
    }
  }
}
