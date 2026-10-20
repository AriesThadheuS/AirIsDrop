import 'package:flutter/material.dart';

class AuthProvider extends ChangeNotifier {
  bool _isAuthenticated = false;
  bool _isHydrated = false;
  String? _redirectPath;

  bool get isAuthenticated => _isAuthenticated;
  bool get isHydrated => _isHydrated;
  String? get redirectPath => _redirectPath;

  void initializeAuth() {
    final token = _getStoredTokenSync();
    _isAuthenticated = token != null && token.isNotEmpty;
    _isHydrated = true;
    notifyListeners();
  }

  String? _getStoredTokenSync() {
    return null;
  }

  void setRedirectPath(String? path) {
    _redirectPath = path;
    notifyListeners();
  }

  void clearRedirectPath() {
    _redirectPath = null;
  }

  void setAuthenticated(bool value) {
    _isAuthenticated = value;
    notifyListeners();
  }
}
