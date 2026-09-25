// ignore_for_file: avoid_web_libraries_in_flutter, deprecated_member_use, uri_does_not_exist

import 'dart:html' as html;
import 'dart:js_util' as js_util;
import 'package:flutter/foundation.dart';
import 'mediapipe_controller.dart';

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
    final handsClass = js_util.getProperty(html.window, 'Hands');
    if (handsClass == null) {
      debugPrint('[MediaPipeController] ⚠️ Hands class not found on window object.');
      return;
    }

    final handsDetector = js_util.callConstructor(handsClass, [
      js_util.jsify({
        'locateFile': js_util.allowInterop((String file, String _) =>
            'https://cdn.jsdelivr.net/npm/@mediapipe/hands/$file'),
      }),
    ]);

    final optionsObj = js_util.newObject();
    js_util.setProperty(optionsObj, 'maxNumHands', 1);
    js_util.setProperty(optionsObj, 'modelComplexity', 1);
    js_util.setProperty(optionsObj, 'minDetectionConfidence', 0.5);
    js_util.setProperty(optionsObj, 'minTrackingConfidence', 0.5);

    js_util.callMethod(handsDetector, 'setOptions', [optionsObj]);

    js_util.callMethod(handsDetector, 'onResults', [
      js_util.allowInterop((dynamic results) {
        if (js_util.hasProperty(html.window, 'onMediaPipeResults')) {
          js_util.callMethod(html.window, 'onMediaPipeResults', [results]);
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
    _webAnimationFrameId = html.window.requestAnimationFrame(frameLoop);
  }

  _webAnimationFrameId = html.window.requestAnimationFrame(frameLoop);
  debugPrint('[MediaPipeController] MediaPipe Web requestAnimationFrame loop started');
}

void stopMediaPipeWebLoop() {
  if (_webAnimationFrameId != null) {
    html.window.cancelAnimationFrame(_webAnimationFrameId!);
    _webAnimationFrameId = null;
  }
  _webLoopRunning = false;
}

void sendVideoElementToMediaPipeWeb(MediaPipeController controller, dynamic handsDetector) {
  if (handsDetector == null || controller.isMediaPipeBusy) return;

  final videoEl = controller.cameraService.webVideoElement;
  if (videoEl == null) return;

  final readyState = (js_util.getProperty(videoEl, 'readyState') as num?)?.toInt() ?? 0;
  if (readyState < 3) return; // HAVE_FUTURE_DATA (3) or HAVE_ENOUGH_DATA (4)

  controller.setMediaPipeBusy(true);

  try {
    final inputObj = js_util.newObject();
    js_util.setProperty(inputObj, 'image', videoEl);

    final dynamic promise = js_util.callMethod(handsDetector, 'send', [inputObj]);
    if (promise != null && js_util.hasProperty(promise, 'then')) {
      js_util.promiseToFuture(promise).then((_) {
        controller.setMediaPipeBusy(false);
      }).catchError((err) {
        controller.setMediaPipeBusy(false);
      });
    } else {
      controller.setMediaPipeBusy(false);
    }
  } catch (e) {
    controller.setMediaPipeBusy(false);
  }
}