// ignore_for_file: avoid_web_libraries_in_flutter

import 'package:flutter/foundation.dart';
import 'dart:html' as html; // web library; conditionally available on web builds

class AuthProvider extends ChangeNotifier {
  bool _isAuthenticated = false;
  bool _isHydrated = true;
  String? _redirectPath;

  AuthProvider() { _hydrateSync(); }
  bool get isAuthenticated => _isAuthenticated;
  bool get isHydrated => _isHydrated;
  String? get redirectPath => _redirectPath;

  void _hydrateSync() {
    if (kIsWeb) {
      try {
        final token = html.window.localStorage['auth_token'];
        _isAuthenticated = token != null && token.isNotEmpty;
      } catch (_) { _isAuthenticated = false; }
    }
    _isHydrated = true;
  }
  void initializeAuth() { _hydrateSync(); notifyListeners(); }
  void setRedirectPath(String? path) { _redirectPath = path; notifyListeners(); }
  void clearRedirectPath() { _redirectPath = null; }
  void setAuthenticated(bool value) {
    _isAuthenticated = value;
    if (kIsWeb) {
      try {
        if (value) { html.window.localStorage['auth_token'] = 'active_session'; }
        else { html.window.localStorage.remove('auth_token'); }
      } catch (_) {}
    }
    notifyListeners();
  }
  void logout() { setAuthenticated(false); _redirectPath = null; }
}
final authProvider = AuthProvider();