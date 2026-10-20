import 'package:flutter/material.dart';

class AuthProvider extends ChangeNotifier {
  bool isAuthenticated = false;
  bool isHydrated = false;
  String? redirectPath;

  void setRedirectPath(String? path) {
    redirectPath = path;
    notifyListeners();
  }
  void clearRedirectPath() {
    redirectPath = null;
    notifyListeners();
  }
  void setAuthenticated(bool v) {
    isAuthenticated = v;
    notifyListeners();
  }
  void setHydrated(bool v) {
    isHydrated = v;
    notifyListeners();
  }

  Future<void> initializeAuth() async {
    // Read token from storage; set auth state; complete hydration
    final token = null; // Placeholder: await _storage.read('auth_token')
    if (token != null) {
      isAuthenticated = true;
    }
    isHydrated = true;
    notifyListeners();
  }
}
