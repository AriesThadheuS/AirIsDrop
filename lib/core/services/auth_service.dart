import 'dart:async';
import 'dart:convert';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

/// ─────────────────────────────────────────────────────────────────────────────
/// AuthService — Firebase Auth + Dual Database (MySQL / Django) User Sync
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
      'displayName': user.displayName ??
          (email.contains('@') ? email.split('@')[0] : 'User'),
    };
  }

  Map<String, dynamic>? get receiverData => senderData;

  double? _currentLat;
  double? _currentLon;
  double? get currentLat => _currentLat;
  double? get currentLon => _currentLon;

  // ── Firebase Auth Operations ─────────────────────────────────────────────────

  Future<UserCredential> signInWithEmail(String email, String password) async {
    try {
      final cred = await _auth.signInWithEmailAndPassword(
        email: email.trim(),
        password: password,
      );
      if (cred.user != null) {
        unawaited(syncUserToMysql(cred.user!, authProvider: 'email'));
      }
      return cred;
    } on FirebaseAuthException catch (e) {
      throw _translateAuthError(e);
    } catch (e) {
      throw 'An unexpected error occurred. Please try again.';
    }
  }

  Future<UserCredential> signUpWithEmail(String email, String password) async {
    try {
      final cred = await _auth.createUserWithEmailAndPassword(
        email: email.trim(),
        password: password,
      );
      if (cred.user != null) {
        unawaited(syncUserToMysql(cred.user!, authProvider: 'email'));
      }
      return cred;
    } on FirebaseAuthException catch (e) {
      throw _translateAuthError(e);
    } catch (e) {
      throw 'An unexpected error occurred. Please try again.';
    }
  }

  /// Translates Firebase error codes into user-friendly messages
  String _translateAuthError(FirebaseAuthException e) {
    debugPrint('[AuthService] FirebaseAuthException code: ${e.code}');
    switch (e.code) {
      case 'api-key-not-valid':
      case 'invalid-api-key':
        return 'System Configuration Error: Invalid Firebase API Key. Please update firebase_options.dart.';
      case 'email-already-in-use':
        return 'This email address is already registered.';
      case 'weak-password':
        return 'Password should be at least 6 characters.';
      case 'user-not-found':
        return 'No account found for this email.';
      case 'wrong-password':
      case 'invalid-credential':
        return 'Incorrect password. Please try again.';
      case 'invalid-email':
        return 'Invalid email address format.';
      case 'user-disabled':
        return 'This account has been disabled.';
      case 'too-many-requests':
        return 'Too many attempts. Please wait and retry.';
      case 'operation-not-allowed':
        return 'Email/password accounts are not enabled.';
      case 'network-request-failed':
        return 'Network error. Check your connection.';
      default:
        return e.message ?? 'Authentication failed. (${e.code})';
    }
  }

  /// Triggers HTTP POST to Express / Django backend (/api/auth/sync-user)
  /// 5-second timeout — never blocks the UI thread.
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

  Future<({double? lat, double? lon})> syncWithLocation() async {
    return (lat: _currentLat, lon: _currentLon);
  }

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

  Future<void> updateLocation(double lat, double lon) async {
    _currentLat = lat;
    _currentLon = lon;
  }

  Future<void> updateProfile({String? displayName}) async {
    final user = _auth.currentUser;
    if (user == null) throw Exception('No user logged in');
    if (displayName != null && displayName.trim().isNotEmpty) {
      await user.updateDisplayName(displayName.trim());
      await user.reload();
      unawaited(syncUserToMysql(_auth.currentUser ?? user));
    }
  }

  Future<void> deleteAccount() async {
    final user = _auth.currentUser;
    if (user == null) throw Exception('No user logged in');
    final uid = user.uid;
    try {
      final idToken = await user.getIdToken();
      await http
          .delete(
            Uri.parse('$_baseUrl/api/auth/user/$uid'),
            headers: {'Authorization': 'Bearer $idToken'},
          )
          .timeout(const Duration(seconds: 5));
    } catch (e) {
      debugPrint('[AuthService] DB delete user warning: $e');
    }
    await user.delete();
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
