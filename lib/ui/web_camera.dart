// Conditional export:
// - On Flutter Web  -> `web_camera_html.dart` (dart:html getUserMedia)
// - On Mobile/Desktop -> `web_camera_stub.dart` (no-op stub)
export 'web_camera_stub.dart'
    if (dart.library.html) 'web_camera_html.dart';
