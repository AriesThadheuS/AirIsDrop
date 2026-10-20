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
}
