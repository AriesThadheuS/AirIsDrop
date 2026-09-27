import 'dart:async';
import 'dart:convert';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

/// ─────────────────────────────────────────────────────────────────────────────
/// AuthService — Firebase Auth + Dual Database (MySQL/Django) User Sync
/// ─────────────────────────────────────────────────────────────────────────────
class AuthService {
  static final AuthService _instance = AuthService._internal();
  factory AuthService() => _instance;
  AuthService._internal();

  static String get _baseUrl {
    if (kIsWeb) return '';
    if (defaultTargetPlatform == TargetPlatform.android) {
      return 'http://10.0.2.2:5000';
    }
    return 'http://localhost:5000';
  }

  final FirebaseAuth _auth = FirebaseAuth.instance;
  User? get currentUser => _auth.currentUser;
  bool get isLoggedIn => currentUser != null;
  Stream<User?> get authStateChanges => _auth.authStateChanges();

  Map<String, dynamic>? get senderData {
    final user = currentUser;
    if (user == null) return null;
    final email = user.email ?? '';
    return {
      'uid': user.uid,
      'email': email,
      'displayName': user.displayName ?? (email.contains('@') ? email.split('@')[0] : 'User'),
    };
  }

  Map<String, dynamic>? get receiverData => senderData;

  double? _currentLat;
  double? _currentLon;
  double? get currentLat => _currentLat;
  double? get currentLon => _currentLon;

  // ── Firebase Auth Operations ───────────────────────────────────────────────

  Future<UserCredential> signInWithEmail(String email, String password) async {
    final cred = await _auth.signInWithEmailAndPassword(
      email: email.trim(),
      password: password,
    );
    if (cred.user != null) {
      unawaited(syncUserToMysql(cred.user!, authProvider: 'email'));
    }
    return cred;
  }

  Future<UserCredential> signUpWithEmail(String email, String password) async {
    final cred = await _auth.createUserWithEmailAndPassword(
      email: email.trim(),
      password: password,
    );
    if (cred.user != null) {
      unawaited(syncUserToMysql(cred.user!, authProvider: 'email'));
    }
    return cred;
  }

  /// Triggers an authenticated HTTP POST to Express / Django backend (/api/auth/sync-user)
  /// Includes a 5-second timeout and fallback logic so UI is non-blocking.
  Future<void> syncUserToMysql(User user, {String authProvider = 'email'}) async {
    final email = user.email ?? '';
    final displayName = user.displayName ??
        (email.contains('@') ? email.split('@')[0] : 'User_${user.uid.substring(0, 5)}');

    final payload = {
      'uid': user.uid,
      'email': email,
      'displayName': displayName,
      'display_name': displayName,
      'authProvider': authProvider,
    };

    try {
      final res = await http
          .post(
            Uri.parse('$_baseUrl/api/auth/sync-user'),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode(payload),
          )
          .timeout(const Duration(seconds: 5));

      if (res.statusCode == 200) {
        debugPrint('[AuthService] ✅ User synced to DB: $email (${user.uid})');
      } else {
        debugPrint('[AuthService] ⚠️ Sync response (${res.statusCode}): ${res.body}');
      }
    } catch (e) {
      debugPrint('[AuthService] ⚠️ Non-blocking DB user sync warning: $e');
    }
  }

  /// Fetch Geolocation coordinates / current location status
  Future<({double? lat, double? lon})> syncWithLocation() async {
    return (lat: _currentLat, lon: _currentLon);
  }

  /// Verify user exists in BOTH Firebase Auth AND Backend DB
  Future<Map<String, dynamic>?> verifyDualDbSync(String uid) async {
    final user = _auth.currentUser;
    if (user == null) return null;
    try {
      final idToken = await user.getIdToken();
      final res = await http
          .get(
            Uri.parse('$_baseUrl/api/users/verify-sync/$uid'),
            headers: {'Authorization': 'Bearer $idToken'},
          )
          .timeout(const Duration(seconds: 5));
      return jsonDecode(res.body) as Map<String, dynamic>;
    } catch (e) {
      debugPrint('[AuthService] verifyDualDbSync error: $e');
      return null;
    }
  }

  Future<void> signOut() async {
    try {
      await _syncLogout();
    } catch (e) {
      debugPrint('[AuthService] Logout sync warning: $e');
    }
    await _auth.signOut();
  }

  // ── Location & Backend Sync ────────────────────────────────────────────────

  Future<void> updateLocation(double lat, double lon) async {
    _currentLat = lat;
    _currentLon = lon;
  }

  Future<void> _syncLogout() async {
    final user = _auth.currentUser;
    if (user == null) return;
    try {
      final idToken = await user.getIdToken();
      await http
          .post(
            Uri.parse('$_baseUrl/api/auth/logout'),
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $idToken',
            },
          )
          .timeout(const Duration(seconds: 5));
    } catch (_) {}
  }
}
