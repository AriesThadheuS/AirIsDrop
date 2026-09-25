import 'dart:convert';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

/// ─────────────────────────────────────────────────────────────────────────────
/// AuthService — Firebase Auth + MySQL user sync + GPS location
/// ─────────────────────────────────────────────────────────────────────────────
class AuthService {
  static final AuthService _instance = AuthService._internal();
  factory AuthService() => _instance;
  AuthService._internal();

  static const String _baseUrl = kIsWeb ? '' : 'http://localhost:5000';

  final FirebaseAuth _auth = FirebaseAuth.instance;
  User? get currentUser => _auth.currentUser;
  Stream<User?> get authStateChanges => _auth.authStateChanges();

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
    await _syncToBackend(lat: _currentLat, lon: _currentLon);
    return cred;
  }

  Future<UserCredential> signUpWithEmail(String email, String password) async {
    final cred = await _auth.createUserWithEmailAndPassword(
      email: email.trim(),
      password: password,
    );
    // Dual-DB sync: register user in MySQL immediately after Firebase Auth creation
    await _syncRegistrationToMysql(cred.user!);
    return cred;
  }

  /// Verify user exists in BOTH Firebase Auth AND MySQL (dual-DB health check)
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
          .timeout(const Duration(seconds: 8));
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

  /// Fetch Geolocation coordinates from browser/device and sync to backend.
  Future<({double? lat, double? lon})> syncWithLocation() async {
    double? lat;
    double? lon;

    try {
      final pos = await _getGeolocation();
      lat = pos?.lat;
      lon = pos?.lon;
      _currentLat = lat;
      _currentLon = lon;
    } catch (e) {
      debugPrint('[AuthService] Geolocation unavailable: $e');
    }

    await _syncToBackend(lat: lat, lon: lon);
    return (lat: lat, lon: lon);
  }

  /// Update only the GPS coordinates and re-sync.
  Future<void> updateLocation(double lat, double lon) async {
    _currentLat = lat;
    _currentLon = lon;
    await _syncToBackend(lat: lat, lon: lon);
  }

  // ── Internal Helpers ───────────────────────────────────────────────────────

  /// Called exclusively on sign-up — posts to /api/users/register for dual-DB upsert
  Future<void> _syncRegistrationToMysql(User user) async {
    try {
      final idToken = await user.getIdToken();
      final res = await http
          .post(
            Uri.parse('$_baseUrl/api/users/register'),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode({
              'idToken': idToken,
              'email': user.email ?? '',
              'role': 'user',
            }),
          )
          .timeout(const Duration(seconds: 10));

      if (res.statusCode == 201) {
        debugPrint('[AuthService] ✅ Dual-DB registration sync: ${user.email}');
      } else {
        debugPrint('[AuthService] ⚠️ CRITICAL: MySQL registration sync failed (${res.statusCode}): ${res.body}');
      }
    } catch (e) {
      debugPrint('[AuthService] ⚠️ CRITICAL: Registration sync network error: $e');
    }
  }

  Future<void> _syncToBackend({double? lat, double? lon}) async {
    final user = _auth.currentUser;
    if (user == null) return;

    try {
      final idToken = await user.getIdToken();
      final body = <String, dynamic>{'idToken': idToken};
      if (lat != null) body['lat'] = lat;
      if (lon != null) body['lon'] = lon;

      final res = await http
          .post(
            Uri.parse('$_baseUrl/api/auth/sync'),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode(body),
          )
          .timeout(const Duration(seconds: 10));

      if (res.statusCode == 200) {
        debugPrint('[AuthService] ✅ Synced user ${user.email} at [$lat, $lon]');
      } else {
        debugPrint('[AuthService] Sync response ${res.statusCode}: ${res.body}');
      }
    } catch (e) {
      debugPrint('[AuthService] Backend sync error: $e');
    }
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

  Future<({double lat, double lon})?> _getGeolocation() async {
    if (!kIsWeb) return null;
    // Web: use dart:html window.navigator.geolocation
    try {
      return await _webGeolocation();
    } catch (e) {
      debugPrint('[AuthService] Geolocation call failed: $e');
      return null;
    }
  }

  Future<({double lat, double lon})?> _webGeolocation() async {
    // ignore: avoid_web_libraries_in_flutter
    if (!kIsWeb) return null;
    return null; // Implemented via JS interop in auth_service_web.dart
  }
}
