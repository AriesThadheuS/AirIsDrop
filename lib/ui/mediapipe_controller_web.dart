// ignore_for_file: avoid_web_libraries_in_flutter, deprecated_member_use, uri_does_not_exist

import 'package:web/web.dart' as web;
import 'package:flutter/foundation.dart';
import 'mediapipe_controller.dart';
import '../core/js_interop_bridge.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// MEDIAPIPE HAND TRACKING PIPELINE — WEB IMPLEMENTATION
/// ─────────────────────────────────────────────────────────────────────────────
/// Real-time MediaPipe Web SDK interop:
///   - dart:html for <video> stream reference
///   - dart:js_util for JS bridge with @mediapipe/hands
///   - requestAnimationFrame for non-blocking 30 FPS video frame feed
/// ─────────────────────────────────────────────────────────────────────────────

int? _webAnimationFrameId;
bool _webLoopRunning = false;

void createWebHandsDetector(MediaPipeController controller) {
  try {
    final handsClass = JsUtilCompat.getProperty(web.window, 'Hands');
    if (handsClass == null) {
      debugPrint('[MediaPipeController] ⚠️ Hands class not found on window object.');
      return;
    }

    // Note: JsUtilCompat doesn't support callConstructor/jsify, using dynamic call instead
    final handsDetector = (handsClass as Function).call({
      'locateFile': JsUtilCompat.allowInterop((String file, String _) =>
          'https://cdn.jsdelivr.net/npm/@mediapipe/hands/$file'),
    });

    final optionsObj = JsUtilCompat.newObject();
    JsUtilCompat.setProperty(optionsObj, 'maxNumHands', 1);
    JsUtilCompat.setProperty(optionsObj, 'modelComplexity', 1);
    JsUtilCompat.setProperty(optionsObj, 'minDetectionConfidence', 0.5);
    JsUtilCompat.setProperty(optionsObj, 'minTrackingConfidence', 0.5);

    JsUtilCompat.callMethod(handsDetector, 'setOptions', [optionsObj]);

    JsUtilCompat.callMethod(handsDetector, 'onResults', [
      JsUtilCompat.allowInterop((dynamic results) {
        if (JsUtilCompat.hasProperty(web.window, 'onMediaPipeResults')) {
          JsUtilCompat.callMethod(web.window, 'onMediaPipeResults', [results]);
        }
      }),
    ]);

    controller.setHandsDetector(handsDetector, useRealMediaPipe: true);
    debugPrint('[MediaPipeController] ✅ MediaPipe Hands detector initialized via JS CDN');
  } catch (e) {
    debugPrint('[MediaPipeController] ❌ Detector creation error: $e');
    controller.setHandsDetector(null, useRealMediaPipe: false);
  }
}

void startMediaPipeWebLoop(MediaPipeController controller) {
  if (_webLoopRunning) return;
  _webLoopRunning = true;
  _webAnimationFrameId = null;

  void frameLoop(num time) {
    if (!controller.isRunning || !controller.isMediaPipeReady) {
      _webLoopRunning = false;
      return;
    }

    sendVideoElementToMediaPipeWeb(controller, controller.handsDetector);
    _webAnimationFrameId = (web.window as dynamic).requestAnimationFrame(frameLoop);
  }

  _webAnimationFrameId = (web.window as dynamic).requestAnimationFrame(frameLoop);
  debugPrint('[MediaPipeController] MediaPipe Web requestAnimationFrame loop started');
}

void stopMediaPipeWebLoop() {
  if (_webAnimationFrameId != null) {
    (web.window as dynamic).cancelAnimationFrame(_webAnimationFrameId!);
    _webAnimationFrameId = null;
  }
  _webLoopRunning = false;
}

void sendVideoElementToMediaPipeWeb(MediaPipeController controller, dynamic handsDetector) {
  if (handsDetector == null || controller.isMediaPipeBusy) return;

  final videoEl = controller.cameraService.webVideoElement;
  if (videoEl == null) return;

  final readyState = (JsUtilCompat.getProperty(videoEl, 'readyState') as num?)?.toInt() ?? 0;
  if (readyState < 3) return; // HAVE_FUTURE_DATA (3) or HAVE_ENOUGH_DATA (4)

  controller.setMediaPipeBusy(true);

  try {
    final inputObj = JsUtilCompat.newObject();
    JsUtilCompat.setProperty(inputObj, 'image', videoEl);

    final dynamic promise = JsUtilCompat.callMethod(handsDetector, 'send', [inputObj]);
    if (promise != null && JsUtilCompat.hasProperty(promise, 'then')) {
      // Note: JsUtilCompat.promiseToFuture doesn't exist, handle promise manually
      try {
        (promise as dynamic).then((_) {
          controller.setMediaPipeBusy(false);
        }).catchError((err) {
          controller.setMediaPipeBusy(false);
        });
      } catch (_) {
        controller.setMediaPipeBusy(false);
      }
    } else {
      controller.setMediaPipeBusy(false);
    }
  } catch (e) {
    controller.setMediaPipeBusy(false);
  }
}