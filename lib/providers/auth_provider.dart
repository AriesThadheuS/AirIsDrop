import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';
// ignore: avoid_web_libraries_in_flutter
import 'dart:html' as html;

class AuthProvider extends ChangeNotifier {
  bool _isAuthenticated = false;
  bool _isHydrated = true;
  String? _redirectPath;

  AuthProvider() {
    _hydrateSync();
  }

  bool get isAuthenticated => _isAuthenticated;
  bool get isHydrated => _isHydrated;
  String? get redirectPath => _redirectPath;

  void _hydrateSync() {
    if (kIsWeb) {
      try {
        final token = html.window.localStorage['auth_token'];
        _isAuthenticated = token != null && token.isNotEmpty;
      } catch (_) {
        _isAuthenticated = false;
      }
    }
    _isHydrated = true;
    notifyListeners();
    notifyListeners();
  }

  void initializeAuth() {
    notifyListeners();
    _hydrateSync();
  }

  void setRedirectPath(String? path) {
    _redirectPath = path;
  }

  void clearRedirectPath() {
    _redirectPath = null;
  }

  void setAuthenticated(bool value) {
    _isAuthenticated = value;
    if (kIsWeb) {
      if (value) {
        html.window.localStorage['auth_token'] = 'active_session';
      } else {
        html.window.localStorage.remove('auth_token');
      }
    }
  }

  void logout() {
    setAuthenticated(false);
    _redirectPath = null;
  }
}
