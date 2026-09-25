// ignore_for_file: avoid_web_libraries_in_flutter, deprecated_member_use
import 'dart:async';
import 'dart:html' as html;
import 'package:flutter/foundation.dart';

/// Web-specific geolocation override for AuthService.
/// Call once at startup to patch the geolocation resolver.
void registerWebGeolocationProvider() {
  if (!kIsWeb) return;
  debugPrint('[AuthService] Web Geolocation provider registered');
}

/// Invokes browser Geolocation API via dart:html and returns lat/lon.
Future<({double lat, double lon})?> getWebGeolocation() async {
  if (!kIsWeb) return null;
  try {
    final completer = Completer<({double lat, double lon})?>();
    html.window.navigator.geolocation.getCurrentPosition(
      enableHighAccuracy: true,
      timeout: const Duration(seconds: 10),
    ).then((pos) {
      final lat = pos.coords!.latitude!.toDouble();
      final lon = pos.coords!.longitude!.toDouble();
      completer.complete((lat: lat, lon: lon));
    }).catchError((e) {
      debugPrint('[AuthService] Geolocation error: $e');
      completer.complete(null);
    });
    return await completer.future.timeout(const Duration(seconds: 12), onTimeout: () => null);
  } catch (e) {
    debugPrint('[AuthService] Geolocation exception: $e');
    return null;
  }
}
