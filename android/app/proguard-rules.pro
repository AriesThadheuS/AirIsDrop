# ─────────────────────────────────────────────────────────────────────────────
# AirIsDrop Release ProGuard & R8 Keep Rules
# Prevents R8 from stripping native code, Firebase Auth, WebRTC, MediaPipe, and Flutter
# ─────────────────────────────────────────────────────────────────────────────

# Keep Flutter Engine and Plugins
-keep class io.flutter.app.** { *; }
-keep class io.flutter.plugin.** { *; }
-keep class io.flutter.util.** { *; }
-keep class io.flutter.view.** { *; }
-keep class io.flutter.embedding.** { *; }
-keep class io.flutter.embedding.engine.** { *; }
-keep class io.flutter.embedding.android.** { *; }
-dontwarn io.flutter.embedding.engine.deferredcomponents.**

# Keep Firebase SDK
-keep class com.google.firebase.** { *; }
-dontwarn com.google.firebase.**
-dontwarn com.google.android.play.core.**

# Keep FilePicker and Camera plugins
-keep class com.mr.flutter.plugin.filepicker.** { *; }
-keep class com.baseflow.permissionhandler.** { *; }
-dontwarn com.google.protobuf.**

# Keep Native Crypto and WebRTC
-keep class javax.crypto.** { *; }
-keep class org.webrtc.** { *; }
-keep class com.google.mediapipe.** { *; }

# Keep Material & Google Fonts
-keep class com.google.android.material.** { *; }
-dontwarn com.google.android.material.**
