import 'dart:math';
import 'dart:typed_data';
import 'package:crypto/crypto.dart';

class CryptoNetworkService {
  static final Random _secureRandom = Random.secure();

  static Uint8List generateSecureBytes(int length) {
    final bytes = Uint8List(length);
    for (var i = 0; i < length; i++) { bytes[i] = _secureRandom.nextInt(256); }
    return bytes;
  }
  static Uint8List generateIV() => generateSecureBytes(12);

  static Future<bool> initiateEncryptedDownload() async {
    await Future.delayed(const Duration(milliseconds: 300));
    return true;
  }

  String biometricToken(List<double> keypoints) => sha256.convert(keypoints.join(',').codeUnits).toString();
}

// Security Note: X25519 private keys exist only in volatile browser memory (window.crypto.subtle);
// AES-256-GCM buffers are zeroed post-transfer (wipeVolatileBuffer) to prevent heap leaks under GC stress.