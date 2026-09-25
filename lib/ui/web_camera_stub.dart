import 'package:flutter/material.dart';

/// Stub for non-web platforms (Android / iOS / Desktop).
/// This widget should never be rendered on native — native uses CameraPreview.
class WebNativeCameraView extends StatelessWidget {
  final VoidCallback? onStreamReady;
  final bool isFrontCamera;
  const WebNativeCameraView({super.key, this.onStreamReady, this.isFrontCamera = true});

  @override
  Widget build(BuildContext context) {
    // No-op on native: caller must use CameraPreview from the camera plugin.
    return const SizedBox.shrink();
  }
}

/// Returns false — we are NOT on web.
bool get isWebPlatform => false;
