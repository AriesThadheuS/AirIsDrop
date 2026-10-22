// ignore_for_file: avoid_web_libraries_in_flutter
import 'dart:html' as html;

/// Web implementation — reads/writes from localStorage.
String? getAuthToken() {
  try {
    return html.window.localStorage['auth_token'];
  } catch (_) {
    return null;
  }
}

void setAuthToken(String? value) {
  try {
    if (value != null) {
      html.window.localStorage['auth_token'] = value;
    } else {
      html.window.localStorage.remove('auth_token');
    }
  } catch (_) {}
}

void removeAuthToken() {
  try {
    html.window.localStorage.remove('auth_token');
  } catch (_) {}
}
