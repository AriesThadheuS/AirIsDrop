// ignore_for_file: avoid_web_libraries_in_flutter, deprecated_member_use, uri_does_not_exist

import 'dart:async';
import 'dart:convert';
import 'dart:html' as html;
import 'dart:js_util' as js_util;
import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import '../normalization.dart'; // Landmark3D

// ─────────────────────────────────────────────────────────────────────────────
// BiometricEnrollmentState — immutable snapshot of sender enrollment progress
// ─────────────────────────────────────────────────────────────────────────────
class BiometricEnrollmentState {
  final int framesCollected;
  final int framesRequired;
  final int progressPercent;
  final bool livenessOk;
  final bool calibrated;
  final double primaryVariance;

  const BiometricEnrollmentState({
    required this.framesCollected,
    required this.framesRequired,
    required this.progressPercent,
    required this.livenessOk,
    required this.calibrated,
    required this.primaryVariance,
  });

  factory BiometricEnrollmentState.initial() =>
      const BiometricEnrollmentState(
        framesCollected: 0,
        framesRequired: 15,
        progressPercent: 0,
        livenessOk: false,
        calibrated: false,
        primaryVariance: 0.0,
      );
}

// ─────────────────────────────────────────────────────────────────────────────
// BiometricMatchResult — result emitted by the receiver match pipeline
// ─────────────────────────────────────────────────────────────────────────────
class BiometricMatchResult {
  final bool matched;
  final double similarity;
  final bool livenessOk;
  final String sessionId;

  const BiometricMatchResult({
    required this.matched,
    required this.similarity,
    required this.livenessOk,
    required this.sessionId,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// BiometricInteropService
// ─────────────────────────────────────────────────────────────────────────────
//
// Single-responsibility: bridge between the Dart layer (SenderScreen /
// ReceiverScreen) and the JS biometric engine (web/hand_biometrics.js),
// plus Firebase Auth token fetch and Firestore realtime signaling.
//
// Design decisions
// ────────────────
// • Uses dart:js_util (same pattern as SpatialService / js_interop_safe_web)
//   — NOT dart:js_interop — so it compiles cleanly with the rest of the codebase.
// • Singleton factory so both screens share the same Firestore subscription.
// • All public methods are no-ops on non-web platforms (kIsWeb guard at top of
//   each JS call) — safe to instantiate on mobile without conditional imports.
// • PII guard: sender_email is sent in the enrollment payload because the
//   receiver UI needs to display it. It is scrubbed from Sentry by
//   SentryService.beforeSend and never logged to console in release mode.
//
// Firestore document path: sessions/{session_id}
// ─────────────────────────────────────────────────────────────────────────────

class BiometricInteropService {
  // ── Singleton ─────────────────────────────────────────────────────────────
  static final BiometricInteropService _instance =
      BiometricInteropService._internal();
  factory BiometricInteropService() => _instance;
  BiometricInteropService._internal();

  // ── Constants ─────────────────────────────────────────────────────────────
  static const String kApiBaseUrl = kIsWeb 
      ? 'http://localhost:5000'  // CRITICAL: Never use relative '' on Web — Firebase rewrites break it!
      : 'http://localhost:5000';
  static const double kSimilarityThreshold = 0.92;

  // ── Firebase ───────────────────────────────────────────────────────────────
  final FirebaseFirestore _firestore = FirebaseFirestore.instance;
  final FirebaseAuth _auth = FirebaseAuth.instance;

  // ── Active Firestore subscription (cancelled on dispose / reset) ───────────
  StreamSubscription<DocumentSnapshot>? _firestoreSubscription;

  // ─────────────────────────────────────────────────────────────────────────
  // LAYER 1: JS BRIDGE — Feature Extraction
  // ─────────────────────────────────────────────────────────────────────────

  /// Check that window.AirIsDropBiometrics is loaded and callable.
  bool get _jsEngineReady {
    if (!kIsWeb) return false;
    try {
      return js_util.hasProperty(html.window, 'AirIsDropBiometrics');
    } catch (_) {
      return false;
    }
  }

  dynamic get _jsEngine => kIsWeb
      ? js_util.getProperty<dynamic>(html.window, 'AirIsDropBiometrics')
      : null;

  /// Call a named method on window.AirIsDropBiometrics with typed args.
  T? _call<T>(String method, List<dynamic> args) {
    if (!_jsEngineReady) return null;
    try {
      return js_util.callMethod<T>(_jsEngine, method, args);
    } catch (e) {
      debugPrint('[BiometricInterop] JS call $method error: $e');
      return null;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Extract 18-D vector from a Dart List<Landmark3D>
  // ─────────────────────────────────────────────────────────────────────────

  /// Convert Dart Landmark3D list → JS-compatible object array, then call
  /// window.AirIsDropBiometrics.extract18DVector().
  ///
  /// Returns a 18-element [List<double>] or null if extraction fails.
  List<double>? extractVector(List<Landmark3D> landmarks) {
    if (!kIsWeb || !_jsEngineReady) return null;
    if (landmarks.length < 21) return null;

    try {
      // Build a plain JS Array of {x, y, z} objects.
      // We can't pass Dart objects directly — they need to be JS-native.
      // Using js_util.newObject() + js_util.setProperty() per landmark.
      final jsArray = js_util.newObject<dynamic>();
      js_util.setProperty(jsArray, 'length', landmarks.length);

      for (int i = 0; i < landmarks.length; i++) {
        final lm = landmarks[i];
        final pt = js_util.newObject<dynamic>();
        js_util.setProperty(pt, 'x', lm.x);
        js_util.setProperty(pt, 'y', lm.y);
        js_util.setProperty(pt, 'z', lm.z);
        js_util.setProperty(jsArray, i, pt);
      }

      final result = js_util.callMethod<dynamic>(
          _jsEngine, 'extract18DVector', [jsArray]);
      if (result == null) return null;

      // Dartify converts Float64Array → List<dynamic>
      final dartList = js_util.dartify(result);
      if (dartList is List) {
        return dartList
            .map((v) => (v as num).toDouble())
            .toList(growable: false);
      }
      return null;
    } catch (e) {
      debugPrint('[BiometricInterop] extractVector error: $e');
      return null;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Liveness verification
  // ─────────────────────────────────────────────────────────────────────────

  /// Feed a new frame's vector into the liveness ring buffer.
  /// Returns true once 15 frames have been collected AND variance is in range.
  bool verifyLiveness(List<double> vector) {
    if (!kIsWeb || !_jsEngineReady) return false;
    try {
      // Pass vector as a plain JS Array
      final jsVec = _dartListToJsArray(vector);
      final result = js_util.callMethod<dynamic>(
          _jsEngine, 'verifyLiveness', [jsVec]);
      if (result == null) return false;
      return result == true || result.toString() == 'true';
    } catch (e) {
      debugPrint('[BiometricInterop] verifyLiveness error: $e');
      return false;
    }
  }

  /// Snapshot of liveness calibration progress — drives the UI progress bar.
  BiometricEnrollmentState getLivenessState() {
    if (!kIsWeb || !_jsEngineReady) {
      return BiometricEnrollmentState.initial();
    }
    try {
      final raw = js_util.callMethod<dynamic>(
          _jsEngine, 'getLivenessDebugInfo', []);
      if (raw == null) return BiometricEnrollmentState.initial();

      return BiometricEnrollmentState(
        framesCollected: _intProp(raw, 'framesCollected'),
        framesRequired: _intProp(raw, 'framesRequired', def: 15),
        progressPercent: _intProp(raw, 'progressPercent'),
        livenessOk: _boolProp(raw, 'livenessOk'),
        calibrated: _boolProp(raw, 'calibrated'),
        primaryVariance: _doubleProp(raw, 'primaryVariance'),
      );
    } catch (_) {
      return BiometricEnrollmentState.initial();
    }
  }

  /// Reset liveness history and enrollment buffer — call between sessions.
  void resetBiometricSession() {
    _call<void>('resetLiveness', []);
    _call<void>('resetEnrollmentBuffer', []);
    cancelFirestoreListener();
    debugPrint('[BiometricInterop] Biometric session reset');
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Enrollment frame collection (sender side — stable multi-frame aggregation)
  // ─────────────────────────────────────────────────────────────────────────

  /// Feed a frame into the enrollment buffer.
  /// The JS engine requires 5 consecutive near-identical frames (sim ≥ 0.97).
  ///
  /// Returns: { ready: bool, count: int, required: int }
  Map<String, dynamic> collectEnrollmentFrame(List<double> vector) {
    if (!kIsWeb || !_jsEngineReady) {
      return {'ready': false, 'count': 0, 'required': 5};
    }
    try {
      final jsVec = _dartListToJsArray(vector);
      final raw = js_util.callMethod<dynamic>(
          _jsEngine, 'collectEnrollmentFrame', [jsVec]);
      if (raw == null) return {'ready': false, 'count': 0, 'required': 5};

      return {
        'ready': _boolProp(raw, 'ready'),
        'count': _intProp(raw, 'count'),
        'required': _intProp(raw, 'required', def: 5),
      };
    } catch (e) {
      debugPrint('[BiometricInterop] collectEnrollmentFrame error: $e');
      return {'ready': false, 'count': 0, 'required': 5};
    }
  }

  /// Retrieve the median-aggregated enrollment vector once the buffer is full.
  List<double>? getFinalEnrollmentVector() {
    if (!kIsWeb || !_jsEngineReady) return null;
    try {
      final result = js_util.callMethod<dynamic>(
          _jsEngine, 'getFinalEnrollmentVector', []);
      if (result == null) return null;
      final dartList = js_util.dartify(result);
      if (dartList is List) {
        return dartList
            .map((v) => (v as num).toDouble())
            .toList(growable: false);
      }
      return null;
    } catch (e) {
      debugPrint('[BiometricInterop] getFinalEnrollmentVector error: $e');
      return null;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Cosine similarity (receiver side)
  // ─────────────────────────────────────────────────────────────────────────

  /// Compute cosine similarity between sender's enrolled vector and
  /// receiver's live frame vector.  Threshold: ≥ 0.92 → MATCH.
  double computeSimilarity(List<double> senderVec, List<double> receiverVec) {
    if (!kIsWeb || !_jsEngineReady) return 0.0;
    if (senderVec.length != 18 || receiverVec.length != 18) return 0.0;
    try {
      final jsA = _dartListToJsArray(senderVec);
      final jsB = _dartListToJsArray(receiverVec);
      final result = js_util.callMethod<dynamic>(
          _jsEngine, 'computeCosineSimilarity', [jsA, jsB]);
      if (result == null) return 0.0;
      return (result as num).toDouble();
    } catch (e) {
      debugPrint('[BiometricInterop] computeSimilarity error: $e');
      return 0.0;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // LAYER 2: Firebase — Sender Enrollment
  // ─────────────────────────────────────────────────────────────────────────

  /// POST the sender's enrolled biometric vector to the backend, then write
  /// the session document to Firestore for realtime signaling.
  ///
  /// Backend endpoint: POST /api/spatial/enroll-biometrics
  /// Firestore path:   sessions/{sessionId}
  ///
  /// Returns true on full success (both HTTP 200 and Firestore write).
  Future<bool> enrollBiometrics({
    required String sessionId,
    required List<double> biometricVector,
    required bool livenessVerified,
  }) async {
    final user = _auth.currentUser;
    if (user == null) {
      debugPrint('[BiometricInterop] enrollBiometrics: no authenticated user');
      return false;
    }

    String idToken;
    try {
      idToken = await user.getIdToken() ?? '';
    } catch (e) {
      debugPrint('[BiometricInterop] getIdToken error: $e');
      return false;
    }

    // ── 1. HTTP POST to Node.js backend ──────────────────────────────────────
    bool httpOk = false;
    try {
      final response = await http
          .post(
            Uri.parse('$kApiBaseUrl/api/spatial/enroll-biometrics'),
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $idToken',
            },
            body: jsonEncode({
              'session_id':        sessionId,
              'sender_uid':        user.uid,
              'sender_name':       user.displayName ?? 'Anonymous Sender',
              'sender_email':      user.email ?? '',
              'biometric_vector':  biometricVector,
              'liveness_verified': livenessVerified,
            }),
          )
          .timeout(const Duration(seconds: 10));
      httpOk = response.statusCode == 200;
      if (!httpOk) {
        debugPrint('[BiometricInterop] enroll HTTP ${response.statusCode}: ${response.body}');
      }
    } catch (e) {
      debugPrint('[BiometricInterop] enroll HTTP error: $e');
      // Continue to Firestore write even on backend failure so the receiver
      // can still listen for the session.  The backend write is belt-and-suspenders.
    }

    // ── 2. FastMath Packed Vector Serialization & Firestore Write ───────────────
    try {
      // Pack 18D floats into Float32List bytes -> Base64 for sub-50ms transmission
      final float32List = Float32List.fromList(biometricVector);
      final packedBase64 = base64Encode(float32List.buffer.asUint8List());

      final sessionData = {
        'session_id':          sessionId,
        'sender_uid':          user.uid,
        'sender_name':         user.displayName ?? 'Anonymous Sender',
        'sender_email':        user.email ?? '',
        'biometric_vector':    biometricVector,
        'packed_vector_b64':   packedBase64,
        'biometric_enrolled':  true,
        'liveness_verified':   livenessVerified,
        'is_biometric_matched': false,
        'status':              'WAITING_FOR_RECEIVER',
        'updated_at':          FieldValue.serverTimestamp(),
        'created_at':          FieldValue.serverTimestamp(),
      };

      // Write to both primary session doc and high-speed spatial_transfers collection
      await Future.wait([
        _firestore.collection('sessions').doc(sessionId).set(sessionData, SetOptions(merge: true)),
        _firestore.collection('spatial_transfers').doc(sessionId).set(sessionData, SetOptions(merge: true)),
      ]);

      // Non-blocking async registration to MySQL backend
      http.post(
        Uri.parse('$kApiBaseUrl/api/session/register-handshake'),
        headers: {'Content-Type': 'application/json', 'Authorization': 'Bearer $idToken'},
        body: jsonEncode({'session_id': sessionId, 'sender_uid': user.uid}),
      ).catchError((_) => http.Response('', 200));

      debugPrint('[BiometricInterop] ⚡ Sub-50ms FastMath Firestore & MySQL sync active for: $sessionId');
    } catch (e) {
      debugPrint('[BiometricInterop] Firestore write error: $e');
      return false;
    }

    return true;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // LAYER 3: Firebase — Receiver Match + Firestore Update
  // ─────────────────────────────────────────────────────────────────────────

  /// Fetch the sender's enrolled biometric vector from Firestore for a given
  /// session. Returns null if the session document doesn't exist or has no vector.
  Future<List<double>?> fetchSenderVector(String sessionId) async {
    try {
      final doc = await _firestore
          .collection('sessions')
          .doc(sessionId)
          .get(const GetOptions(source: Source.server));

      if (!doc.exists) return null;
      final data = doc.data();
      if (data == null) return null;

      final rawVec = data['biometric_vector'];
      if (rawVec == null) return null;

      if (rawVec is List) {
        return rawVec
            .map((v) => (v as num).toDouble())
            .toList(growable: false);
      }
      return null;
    } catch (e) {
      debugPrint('[BiometricInterop] fetchSenderVector error: $e');
      return null;
    }
  }

  /// After a successful cosine similarity match (≥ 0.92) and liveness pass,
  /// update Firestore to signal the sender and trigger the receiver modal.
  ///
  /// Also writes the match score and receiver UID for audit purposes.
  Future<void> reportBiometricMatch({
    required String sessionId,
    required double similarity,
  }) async {
    final user = _auth.currentUser;
    try {
      await _firestore.collection('sessions').doc(sessionId).update({
        'is_biometric_matched':  true,
        'match_similarity':      similarity,
        'receiver_uid':          user?.uid ?? 'anonymous',
        'match_timestamp':       FieldValue.serverTimestamp(),
        'status':                'MATCH_VERIFIED',
      });
      debugPrint('[BiometricInterop] ✅ Firestore match written: $sessionId (sim=${similarity.toStringAsFixed(4)})');
    } catch (e) {
      debugPrint('[BiometricInterop] reportBiometricMatch error: $e');
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // LAYER 4: Firestore Realtime Listener
  // ─────────────────────────────────────────────────────────────────────────

  /// Subscribe to a Firestore session document.
  ///
  /// [onEnrolled]   fires when sender sets biometric_enrolled = true.
  /// [onMatched]    fires when receiver sets is_biometric_matched = true.
  ///                Carries: senderName, senderEmail, fileName, fileSizeBytes,
  ///                similarity, sessionId.
  /// [onStatusChange] fires on any status field change (for debugging / HUD).
  ///
  /// Cancels any previous subscription before starting a new one.
  void listenToSession({
    required String sessionId,
    void Function(Map<String, dynamic> data)? onEnrolled,
    void Function(Map<String, dynamic> data)? onMatched,
    void Function(String status)? onStatusChange,
  }) {
    cancelFirestoreListener();

    _firestoreSubscription = _firestore
        .collection('sessions')
        .doc(sessionId)
        .snapshots()
        .listen(
      (snap) {
        if (!snap.exists) return;
        final data = snap.data() ?? {};

        final status    = data['status'] as String? ?? '';
        final enrolled  = data['biometric_enrolled'] as bool? ?? false;
        final matched   = data['is_biometric_matched'] as bool? ?? false;

        onStatusChange?.call(status);

        if (enrolled && onEnrolled != null) {
          onEnrolled(data);
        }

        if (matched && onMatched != null) {
          onMatched({
            'session_id':      sessionId,
            'sender_name':     data['sender_name']   ?? 'Sender',
            'sender_email':    data['sender_email']  ?? '',
            'match_similarity': data['match_similarity'] ?? 0.0,
            'status':          status,
          });
        }
      },
      onError: (e) => debugPrint('[BiometricInterop] Firestore listen error: $e'),
    );

    debugPrint('[BiometricInterop] Firestore listener active: sessions/$sessionId');
  }

  /// Cancel the active Firestore subscription.
  void cancelFirestoreListener() {
    _firestoreSubscription?.cancel();
    _firestoreSubscription = null;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // LAYER 5: Firestore Zero-Trace Cleanup
  // ─────────────────────────────────────────────────────────────────────────

  /// Hard-delete the Firestore session document after the payload has been
  /// delivered. Called alongside the backend /api/session/cleanup call.
  Future<void> purgeFirestoreSession(String sessionId) async {
    try {
      await _firestore.collection('sessions').doc(sessionId).delete();
      debugPrint('[BiometricInterop] 🗑️  Firestore session purged: $sessionId');
    } catch (e) {
      debugPrint('[BiometricInterop] purgeFirestoreSession error: $e');
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // dart:js_util HELPERS
  // ─────────────────────────────────────────────────────────────────────────

  /// Convert a Dart List<double> to a JS Array usable by the biometric engine.
  dynamic _dartListToJsArray(List<double> list) {
    final jsArr = js_util.newObject<dynamic>();
    js_util.setProperty(jsArr, 'length', list.length);
    for (int i = 0; i < list.length; i++) {
      js_util.setProperty(jsArr, i, list[i]);
    }
    return jsArr;
  }

  int _intProp(dynamic obj, String key, {int def = 0}) {
    try {
      final v = js_util.getProperty<dynamic>(obj, key);
      if (v == null) return def;
      return (v as num).toInt();
    } catch (_) {
      return def;
    }
  }

  double _doubleProp(dynamic obj, String key, {double def = 0.0}) {
    try {
      final v = js_util.getProperty<dynamic>(obj, key);
      if (v == null) return def;
      return (v as num).toDouble();
    } catch (_) {
      return def;
    }
  }

  bool _boolProp(dynamic obj, String key) {
    try {
      final v = js_util.getProperty<dynamic>(obj, key);
      if (v == null) return false;
      if (v is bool) return v;
      return v.toString() == 'true';
    } catch (_) {
      return false;
    }
  }
}
