import 'mediapipe_controller.dart';

void createWebHandsDetector(MediaPipeController controller) {
  controller.setHandsDetector(null, useRealMediaPipe: true);
}

void sendVideoElementToMediaPipeWeb(MediaPipeController controller, dynamic handsDetector) {
  // Mobile uses CameraController stream
}

void startMediaPipeWebLoop(MediaPipeController controller) {
  // Mobile uses CameraController stream
}

void stopMediaPipeWebLoop() {
  // Mobile uses CameraController stream
}