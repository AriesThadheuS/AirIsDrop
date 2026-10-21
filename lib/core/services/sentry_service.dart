// ignore_for_file: avoid_web_libraries_in_flutter, deprecated_member_use, dead_null_aware_expression

import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:sentry_flutter/sentry_flutter.dart';

// Conditional JS interop import — only compiled on web targets.
// On non-web (mobile/desktop) the stub provides a no-op _JsErrorListener.
import 'sentry_service_web_stub.dart'
    if (dart.library.js_interop) 'sentry_service_web.dart';

// ─────────────────────────────────────────────────────────────────────────────
// SentryService — AirIsDrop Frontend Error Tracking & Session Telemetry
// ─────────────────────────────────────────────────────────────────────────────
//
// Responsibilities:
//   • Initialise SentryFlutter with DSN, environment, and release tags.
//   • Override FlutterError.onError and PlatformDispatcher.instance.onError
//     so ALL unhandled Dart/Flutter exceptions are forwarded to Sentry.
//   • On web: listen for window 'error' and 'unhandledrejection' events to
//     capture raw JS Interop errors and CanvasKit WebGL context-loss events
//     that never surface through Dart's error pipeline.
//   • beforeSend scrubber: strip PII (email, uid, filenames, payload bytes)
//     before any event leaves the device.
//   • Attach spatial context to every event via SentryScope tags:
//       session_id, theme_mode, is_grabbing, has_ultrasonic_match.
//   • Expose captureException() and addSpatialBreadcrumb() helpers so screens
//     can report errors without touching Sentry directly.
//
// Usage (in main.dart — wraps the entire app runner):
//   await SentryService.init(
//     dsn: const String.fromEnvironment('SENTRY_DSN', defaultValue: ''),
//     environment: kReleaseMode ? 'production' : 'development',
//     release: 'airisdrop@1.2.0+3',
//     appRunner: _appRunner,
//   );
// ─────────────────────────────────────────────────────────────────────────────

class SentryService {
  SentryService._();

  // ── Mutable spatial context (updated by SenderScreen / ReceiverScreen) ────
  static String? _sessionId;
  static String  _themeMode          = 'dark';
  static bool    _isGrabbing         = false;
  static bool    _hasUltrasonicMatch = false;

  // ── PII regex patterns — runtime final (not const; RegExp is not const) ───
  // Email pattern and Firebase UID (28-char alphanumeric string)
  static final List<RegExp> _piiRegexes = [
    RegExp(r'[\w.+\-]+@[\w\-]+\.[\w.]+'),
    RegExp(r'\b[A-Za-z0-9]{28}\b'),
  ];

  // Keys whose values are always fully redacted regardless of content.
  static const Set<String> _piiKeys = {
    'email', 'uid', 'filename', 'file_name', 'payload', 'content',
    'raw_text', 'sender_email', 'receiver_email', 'idToken', 'firebase_uid',
    'authorization', 'cookie', 'senderE2eePubKey',
  };

  // ── Initialise SentryFlutter (call once from main.dart) ───────────────────
  static Future<void> init({
    required String dsn,
    required String environment,
    required String release,
    required AppRunner appRunner,
  }) async {
    if (dsn.isEmpty) {
      debugPrint('[Sentry] DSN not set — error tracking disabled.');
      await appRunner();
      return;
    }

    await SentryFlutter.init(
      (options) {
        options.dsn              = dsn;
        options.environment      = environment;
        options.release          = release;
        options.debug            = !kReleaseMode;
        options.attachStacktrace = true;

        // ── Sampling: 20% perf traces in prod, 100% errors always ─────────
        // Note: profilesSampleRate does not exist in sentry_flutter 8.x
        options.tracesSampleRate   = kReleaseMode ? 0.2 : 1.0;

        // ── PII scrubber — runs on every event before transmission ─────────
        options.beforeSend = _beforeSend;

        // ── Web-specific options ───────────────────────────────────────────
        if (kIsWeb) {
          options.considerInAppFramesByDefault = true;
          // attachThreads is not meaningful in the browser JS runtime.
          options.attachThreads = false;
        }
      },
      appRunner: appRunner,
    );

    // Install global Dart error handler overrides AFTER SentryFlutter.init()
    // so we chain onto the handlers Sentry itself installed.
    _overrideFlutterErrorHandlers();

    // On web: hook raw JS window.onerror / unhandledrejection and CanvasKit
    // WebGL context-loss events, which bypass Dart's error pipeline entirely.
    if (kIsWeb) {
      _installJsInteropErrorListeners();
    }

    debugPrint('[Sentry] ✅ Initialised — env=$environment release=$release');
  }

  // ── Override Flutter's global error hooks ─────────────────────────────────
  //
  // SentryFlutter.init() has already installed its own FlutterError.onError
  // and PlatformDispatcher.instance.onError overrides. We chain onto them so
  // presentError() still shows the red error screen in debug mode.
  static void _overrideFlutterErrorHandlers() {
    final sentryOnError = FlutterError.onError;
    FlutterError.onError = (FlutterErrorDetails details) {
      // Forward to Sentry with spatial context in the hint.
      unawaited(Sentry.captureException(
        details.exception,
        stackTrace: details.stack,
        hint: Hint.withMap({
          'flutter_error_details': details.exceptionAsString(),
          'library':               details.library ?? 'unknown',
          'context':               details.context?.toDescription() ?? '',
          'session_id':            _sessionId ?? 'none',
          'is_grabbing':           _isGrabbing.toString(),
          'has_ultrasonic_match':  _hasUltrasonicMatch.toString(),
        }),
      ));
      // Chain to Sentry's handler (which calls presentError in debug).
      sentryOnError?.call(details);
    };

    // Capture unhandled async errors from Zone/Isolate/async gaps.
    final sentryOnPlatformError = PlatformDispatcher.instance.onError;
    PlatformDispatcher.instance.onError = (Object error, StackTrace stack) {
      unawaited(Sentry.captureException(error, stackTrace: stack));
      sentryOnPlatformError?.call(error, stack);
      return true; // prevent process termination
    };
  }

  // ── JS Interop error listener (web only) ──────────────────────────────────
  //
  // Hooks into the browser's global error surface to catch:
  //   1. Raw JavaScript exceptions from MediaPipe WASM / JS interop calls
  //      that never cross the Dart/JS boundary as Dart errors.
  //   2. CanvasKit WebGL context-loss events fired on the canvas element.
  //   3. Unhandled Promise rejections from the ultrasonic Web Audio pipeline.
  //
  // Implemented via the conditional import:
  //   sentry_service_web.dart     — real JS interop using dart:js_interop
  //   sentry_service_web_stub.dart — no-op for non-web targets
  static void _installJsInteropErrorListeners() {
    JsErrorListener.install(
      onWindowError: (String message, String source, int lineNo) {
        // Drop CanvasKit / WASM load noise — these are expected on first paint.
        if (message.contains('wasm') && message.contains('compile')) return;
        if (message.contains('v8BreakIterator')) return;

        // CanvasKit WebGL context loss — critical rendering failure.
        final isContextLoss = message.toLowerCase().contains('webgl') &&
            (message.toLowerCase().contains('context lost') ||
             message.toLowerCase().contains('context_lost'));

        unawaited(Sentry.captureMessage(
          '[JS] $message',
          level: isContextLoss ? SentryLevel.fatal : SentryLevel.error,
          withScope: (scope) {
            scope.setTag('error.origin',  'js_interop');
            scope.setTag('error.source',  source);
            scope.setTag('error.line',    lineNo.toString());
            scope.setTag('is_grabbing',   _isGrabbing.toString());
            scope.setTag('session_id',    _sessionId ?? 'none');
            if (isContextLoss) {
              scope.setTag('canvaskit.webgl_context_lost', 'true');
            }
          },
        ));
      },
      onUnhandledRejection: (String reason) {
        // Filter out benign Firebase Installations network timeouts.
        if (reason.contains('firebaseinstallations') &&
            reason.contains('network')) {
          return;
        }

        unawaited(Sentry.captureMessage(
          '[JS:UnhandledRejection] $reason',
          level: SentryLevel.error,
          withScope: (scope) {
            scope.setTag('error.origin', 'js_promise_rejection');
            scope.setTag('session_id',   _sessionId ?? 'none');
          },
        ));
      },
    );
  }

  // ── Spatial context mutators (called from SenderScreen / ReceiverScreen) ──

  /// Attach current spatial transfer context to all subsequent Sentry events.
  static void setSessionContext({
    required String? sessionId,
    required String themeMode,
    required bool isGrabbing,
    required bool hasUltrasonicMatch,
  }) {
    _sessionId           = sessionId;
    _themeMode           = themeMode;
    _isGrabbing          = isGrabbing;
    _hasUltrasonicMatch  = hasUltrasonicMatch;

    Sentry.configureScope((scope) {
      scope.setTag('theme_mode',           themeMode);
      scope.setTag('is_grabbing',          isGrabbing.toString());
      scope.setTag('has_ultrasonic_match', hasUltrasonicMatch.toString());
      if (sessionId != null) {
        // Session ID is NOT PII — it is AIR-<timestamp>, a non-reversible token.
        scope.setTag('session_id', sessionId);
      } else {
        scope.removeTag('session_id');
      }
    });
  }

  /// Record a named breadcrumb for spatial/ultrasonic state transitions.
  static void addSpatialBreadcrumb({
    required String message,
    String category = 'spatial',
    Map<String, dynamic> data = const {},
    SentryLevel level = SentryLevel.info,
  }) {
    // Strip PII from breadcrumb data map before attaching.
    final safeData = Map<String, dynamic>.from(data)
      ..removeWhere((k, _) => _piiKeys.contains(k.toLowerCase()));

    Sentry.addBreadcrumb(Breadcrumb(
      message:   message,
      category:  category,
      level:     level,
      data:      safeData,
      timestamp: DateTime.now().toUtc(),
    ));
  }

  /// Capture an exception with optional spatial context extras.
  /// All extra keys are PII-filtered before being attached.
  static Future<SentryId> captureException(
    Object exception, {
    StackTrace? stackTrace,
    Map<String, dynamic> extras = const {},
  }) {
    final safeExtras = _scrubMap(extras);
    return Sentry.captureException(
      exception,
      stackTrace: stackTrace,
      withScope: (scope) {
        safeExtras.forEach(scope.setExtra);
        // Always attach current spatial context snapshot.
        scope.setExtra('session_id',           _sessionId ?? 'none');
        scope.setExtra('theme_mode',           _themeMode);
        scope.setExtra('is_grabbing',          _isGrabbing);
        scope.setExtra('has_ultrasonic_match', _hasUltrasonicMatch);
      },
    );
  }

  // ── beforeSend PII scrubber ────────────────────────────────────────────────
  // Called on every SentryEvent before it is enqueued for transmission.
  // Returns null to DROP the event; returns the scrubbed event to transmit.
  // NOTE: In sentry_flutter ^8.9.x the beforeSend typedef is
  //   FutureOr<SentryEvent?> Function(SentryEvent event, Hint hint)
  // so the return type annotation must match exactly.
  static SentryEvent? _beforeSend(SentryEvent event, Hint hint) {
    // ── Step 0: Drop known-benign browser noise ──────────────────────────
    final msg = event.exceptions?.firstOrNull?.value?.toLowerCase() ?? '';
    if (msg.contains('mediapipe') && msg.contains('wasm')) return null;
    if (msg.contains('v8breakiterator'))                   return null;
    if (msg.contains('extension context invalidated'))     return null;
    if (msg.contains('firebaseinstallations') && msg.contains('network')) {
      return null;
    }
    if (msg.contains('resizeobserver loop'))               return null;
    if (msg.contains('canvaskit') && msg.contains('fetch')) return null;

    // 1. Scrub request headers (auth tokens, cookies)
    if (event.request != null) {
      final req = event.request!;
      final headers = Map<String, String>.from(req.headers ?? {});
      if (headers.containsKey('authorization')) {
        headers['authorization'] = '[REDACTED]';
      }
      if (headers.containsKey('cookie')) {
        headers['cookie'] = '[REDACTED]';
      }
      // Never transmit raw request body — may contain encrypted file bytes.
      event = event.copyWith(
        request: req.copyWith(headers: headers, data: '[BODY_REDACTED]'),
      );
    }

    // 2. Scrub extra fields (file names, UIDs, tokens)
    if (event.extra != null) {
      event = event.copyWith(extra: _scrubMap(event.extra!));
    }

    // 3. Scrub exception message strings (strip embedded paths and emails)
    if (event.exceptions != null) {
      final cleaned = event.exceptions!.map((ex) {
        final safeMsg = _redactPii(ex.value ?? '');
        return ex.copyWith(value: safeMsg);
      }).toList();
      event = event.copyWith(exceptions: cleaned);
    }

    // 4. Scrub breadcrumb data maps
    if (event.breadcrumbs != null) {
      final cleaned = event.breadcrumbs!.map((b) {
        if (b.data == null) return b;
        return Breadcrumb(
          message:   b.message,
          category:  b.category,
          level:     b.level,
          data:      _scrubMap(b.data!),
          timestamp: b.timestamp,
        );
      }).toList();
      event = event.copyWith(breadcrumbs: cleaned);
    }

    return event;
  }

  // ── PII scrubbing utilities ────────────────────────────────────────────────

  static Map<String, dynamic> _scrubMap(Map<String, dynamic> input) {
    return input.map((key, value) {
      // Full redaction for known PII field names
      if (_piiKeys.contains(key.toLowerCase())) {
        return MapEntry(key, '[REDACTED]');
      }
      if (value is String)               return MapEntry(key, _redactPii(value));
      if (value is Map<String, dynamic>) return MapEntry(key, _scrubMap(value));
      return MapEntry(key, value);
    });
  }

  static String _redactPii(String input) {
    var result = input;
    for (final re in _piiRegexes) {
      result = result.replaceAll(re, '[REDACTED]');
    }
    // Strip OS-level file paths that expose username from directory names
    result = result.replaceAll(
      RegExp(r'(\/Users\/|\\Users\\|\/home\/)[^\s\/\\]+'),
      '[PATH_REDACTED]',
    );
    return result;
  }
}