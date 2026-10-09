// ─────────────────────────────────────────────────────────────────────────────
// sentry_service_web_stub.dart
// No-op stub for non-web targets (mobile, desktop).
// Satisfies the conditional import in sentry_service.dart without pulling in
// any browser-only APIs on platforms that don't support them.
// ─────────────────────────────────────────────────────────────────────────────

/// No-op JS error listener for non-web targets.
class JsErrorListener {
  JsErrorListener._();

  // ignore: avoid_unused_constructor_parameters
  static void install({
    required void Function(String message, String source, int lineNo)
        onWindowError,
    required void Function(String reason) onUnhandledRejection,
  }) {
    // No-op on non-web platforms.
  }
}
