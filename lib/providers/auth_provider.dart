import 'package:flutter/foundation.dart';

// Conditionally import web localStorage helpers —
// uses dart:html on web, no-op stubs on Android/iOS/Desktop.
import 'auth_storage_stub.dart'
    if (dart.library.html) 'auth_storage_web.dart';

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
        final token = getAuthToken();
        _isAuthenticated = token != null && token.isNotEmpty;
      } catch (_) {
        _isAuthenticated = false;
      }
    }
    _isHydrated = true;
  }

  void initializeAuth() {
    _hydrateSync();
    notifyListeners();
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
    if (kIsWeb) {
      try {
        if (value) {
          setAuthToken('active_session');
        } else {
          removeAuthToken();
        }
      } catch (_) {}
    }
    notifyListeners();
  }

  void logout() {
    setAuthenticated(false);
    _redirectPath = null;
  }
}

final authProvider = AuthProvider();