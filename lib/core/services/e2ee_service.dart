// ignore_for_file: avoid_web_libraries_in_flutter, deprecated_member_use, uri_does_not_exist

import 'dart:js_interop';
import 'package:web/web.dart' as web;
import 'package:flutter/foundation.dart';
import 'dart:typed_data';
import '../js_interop_bridge.dart';

// ─────────────────────────────────────────────────────────────────────────────
// E2EEService — Dart bridge to web/crypto_e2ee.js
// ─────────────────────────────────────────────────────────────────────────────
//
// Wraps the Web Crypto API AES-GCM-256 + ECDH P-256 engine exposed by
// crypto_e2ee.js as window.e2ee_* functions.
//
// Key lifecycle (one per transfer session):
//   1. Sender calls generateKeyPair()     → stores (privHandle, pubKeyB64)
//   2. Sender publishes pubKeyB64 inside the /api/stage multipart fields
//   3. Receiver fetches pubKeyB64 from /api/session/status/:id
//   4. Both sides call deriveAESKey(localPrivHandle, remotePubB64)
//      → identical AES-256-GCM key on both sides (ECDH shared secret via HKDF)
//   5. Sender: encryptBytes(aesHandle, plaintext) → upload ciphertext
//   6. Receiver: decryptBytes(aesHandle, ciphertext) → plaintext download
//   7. Both sides call revokeSession() to wipe key handles from memory
//
// On non-web platforms: all methods are safe no-ops returning the input unchanged.
// ─────────────────────────────────────────────────────────────────────────────
class E2EEService {
  static final E2EEService _instance = E2EEService._internal();
  factory E2EEService() => _instance;
  E2EEService._internal();

  // ── Session state ──────────────────────────────────────────────────────────
  // Opaque integer handles managed inside crypto_e2ee.js.
  // Never expose raw CryptoKey objects across the JS/Dart boundary.
  int? _localPrivHandle;
  int? _localPubHandle;
  int? _aesHandle;

  String? _localPublicKeyB64; // our ECDH P-256 public key for exchange

  bool get isReady => _aesHandle != null;
  String? get localPublicKeyB64 => _localPublicKeyB64;

  // ── Availability check ─────────────────────────────────────────────────────
  bool get webCryptoAvailable {
    if (!kIsWeb) return false;
    try {
      return _callJsMethod<bool>('e2ee_isReady', []) == true;
    } catch (_) {
      return false;
    }
  }

  // ── JS Interop Helper ──────────────────────────────────────────────────────
  /// Call a JS function on window object and convert result to Dart type T
  static T? _callJsMethod<T>(String methodName, List<dynamic> args) {
    try {
      final jsWindow = web.window;
      final method = _getProperty(jsWindow, methodName);
      if (method == null) return null;
      return _callFunction(method, args) as T?;
    } catch (e) {
      debugPrint('[E2EE] JS call error for $methodName: $e');
      return null;
    }
  }

  /// Get a property from a JS object
  static dynamic _getProperty(dynamic obj, String key) {
    try {
      if (obj == null) return null;
      // Access via indexing for JS objects
      return (obj as JSObject)[key];
    } catch (_) {
      return null;
    }
  }

  /// Call a JS function with arguments
  static dynamic _callFunction(dynamic func, List<dynamic> args) {
    try {
      if (func is! JSFunction) return null;
      return (func as JSFunction).callAsFunction(...args);
    } catch (e) {
      debugPrint('[E2EE] JS function call error: $e');
      rethrow;
    }
  }

  /// Promisified async JS call (for Promise returns)
  static Future<T> _promiseToFuture<T>(dynamic promise) async {
    try {
      if (promise is Future) return await promise as T;
      if (promise is! JSObject) throw StateError('Not a Promise');
      // Convert JS Promise to Dart Future
      return await (promise as JSPromise<T>).toDart;
    } catch (e) {
      debugPrint('[E2EE] Promise conversion error: $e');
      rethrow;
    }
  }

  // ── 1. Generate ephemeral ECDH P-256 key pair ──────────────────────────────
  // Call once when the sender workspace is entered.
  // Returns the base64 public key to exchange with the receiver.
  Future<String?> generateKeyPair() async {
    if (!kIsWeb) return null;
    try {
      final jsWindow = web.window;
      final method = _getProperty(jsWindow, 'e2ee_generateKeyPair');
      if (method == null) {
        debugPrint('[E2EE] generateKeyPair not found in window');
        return null;
      }
      
      final promise = _callFunction(method, []);
      final result = await _promiseToFuture<JSAny>(promise);
      
      _localPrivHandle   = _getIntProperty(result, 'privateKeyHandle');
      _localPubHandle    = _getIntProperty(result, 'publicKeyHandle');
      _localPublicKeyB64 = _getStringProperty(result, 'publicKeyB64');
      
      debugPrint('[E2EE] Key pair generated. pub=${_localPublicKeyB64?.substring(0, 12)}…');
      return _localPublicKeyB64;
    } catch (e) {
      debugPrint('[E2EE] generateKeyPair error: $e');
      return null;
    }
  }

  // ── 2. Derive shared AES-256-GCM key from ECDH exchange ───────────────────
  // remotePubKeyB64: base64 raw ECDH P-256 public key from the other party.
  // Must be called after generateKeyPair() and before encrypt/decrypt.
  Future<bool> deriveAESKey(String remotePubKeyB64) async {
    if (!kIsWeb) return false;
    if (_localPrivHandle == null) {
      debugPrint('[E2EE] deriveAESKey: no local key pair — call generateKeyPair() first');
      return false;
    }
    try {
      final jsWindow = web.window;
      final method = _getProperty(jsWindow, 'e2ee_deriveAESKey');
      if (method == null) {
        debugPrint('[E2EE] deriveAESKey not found in window');
        return false;
      }
      
      final promise = _callFunction(method, [_localPrivHandle, remotePubKeyB64]);
      final handle = await _promiseToFuture<JSNumber>(promise);
      _aesHandle = (handle as num).toInt();
      
      debugPrint('[E2EE] AES key derived (handle=$_aesHandle)');
      return true;
    } catch (e) {
      debugPrint('[E2EE] deriveAESKey error: $e');
      return false;
    }
  }

  // ── 3. Encrypt plaintext bytes in-browser (AES-GCM-256) ───────────────────
  // Returns wire-format ciphertext: MAGIC(4) + ivLen(4) + iv(12) + cipher(N)
  // Returns plaintext unchanged on non-web or when E2EE is not initialised.
  Future<Uint8List> encryptBytes(Uint8List plaintext) async {
    if (!kIsWeb || _aesHandle == null) return plaintext;
    try {
      final jsWindow = web.window;
      final method = _getProperty(jsWindow, 'e2ee_encrypt');
      if (method == null) return plaintext;
      
      final jsInput = plaintext.toJS;
      final promise = _callFunction(method, [_aesHandle, jsInput]);
      final jsResult = await _promiseToFuture<JSUint8Array>(promise);
      
      final encrypted = _jsUint8ArrayToDart(jsResult);
      debugPrint('[E2EE] Encrypted ${plaintext.length}B → ${encrypted.length}B');
      return encrypted;
    } catch (e) {
      debugPrint('[E2EE] encryptBytes error: $e');
      rethrow;
    }
  }

  // ── 4. Decrypt ciphertext bytes in-browser (AES-GCM-256) ──────────────────
  // Returns plaintext. Throws if auth tag fails (payload tampered).
  // Returns ciphertext unchanged on non-web or when E2EE is not initialised.
  Future<Uint8List> decryptBytes(Uint8List ciphertext) async {
    if (!kIsWeb || _aesHandle == null) return ciphertext;

    // Detect non-E2EE payloads (uploaded before E2EE was wired) gracefully:
    // crypto_e2ee.js writes magic bytes "AIE2" at offset 0.
    if (!_hasE2EEMagic(ciphertext)) {
      debugPrint('[E2EE] No AIE2 magic — returning payload as-is (unencrypted)');
      return ciphertext;
    }

    try {
      final jsWindow = web.window;
      final method = _getProperty(jsWindow, 'e2ee_decrypt');
      if (method == null) return ciphertext;
      
      final jsInput = ciphertext.toJS;
      final promise = _callFunction(method, [_aesHandle, jsInput]);
      final jsResult = await _promiseToFuture<JSUint8Array>(promise);
      
      final decrypted = _jsUint8ArrayToDart(jsResult);
      debugPrint('[E2EE] Decrypted ${ciphertext.length}B → ${decrypted.length}B');
      return decrypted;
    } catch (e) {
      debugPrint('[E2EE] decryptBytes error: $e');
      rethrow;
    }
  }

  // ── 5. Revoke all key handles (forward secrecy) ───────────────────────────
  // Call after download + cleanup, or on dispose()/tab-close.
  void revokeSession() {
    if (!kIsWeb) return;
    for (final handle in [_localPrivHandle, _localPubHandle, _aesHandle]) {
      if (handle != null) {
        try {
          final jsWindow = web.window;
          final method = _getProperty(jsWindow, 'e2ee_revokeKey');
          if (method != null) {
            _callFunction(method, [handle]);
          }
        } catch (_) {}
      }
    }
    _localPrivHandle   = null;
    _localPubHandle    = null;
    _aesHandle         = null;
    _localPublicKeyB64 = null;
    debugPrint('[E2EE] Session keys revoked — forward secrecy enforced');
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  /// Wire-format magic check: first 4 bytes = 0x41 0x49 0x45 0x32 ("AIE2")
  static bool _hasE2EEMagic(Uint8List data) {
    if (data.length < 4) return false;
    return data[0] == 0x41 && data[1] == 0x49 &&
           data[2] == 0x45 && data[3] == 0x32;
  }

  /// Convert a JS Uint8Array to Dart Uint8List
  static Uint8List _jsUint8ArrayToDart(dynamic jsObj) {
    try {
      if (jsObj is JSUint8Array) {
        final list = jsObj.toDart;
        return Uint8List.fromList(list);
      }
    } catch (_) {}

    // Fallback: access via JSObject properties
    try {
      if (jsObj is JSObject) {
        final lenProp = jsObj['length'];
        final len = (lenProp as num).toInt();
        final out = Uint8List(len);
        for (int i = 0; i < len; i++) {
          final val = jsObj[i.toString()];
          out[i] = (val as num).toInt();
        }
        return out;
      }
    } catch (e) {
      throw StateError('[E2EE] Cannot convert JS Uint8Array to Dart: $e');
    }

    throw StateError('[E2EE] Unknown JS object type');
  }

  /// Get an integer property from a JS object
  static int? _getIntProperty(dynamic obj, String key) {
    try {
      if (obj is! JSObject) return null;
      final val = obj[key];
      return val == null ? null : (val as num).toInt();
    } catch (_) {
      return null;
    }
  }

  /// Get a string property from a JS object
  static String? _getStringProperty(dynamic obj, String key) {
    try {
      if (obj is! JSObject) return null;
      final val = obj[key];
      return val?.toString();
    } catch (_) {
      return null;
    }
  }
}
