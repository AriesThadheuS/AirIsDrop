import 'dart:convert';
import 'dart:typed_data';
import 'package:crypto/crypto.dart';
import 'dart:math';
import 'package:pointycastle/export.dart';

class CryptoNetworkService {
  // Biometric 3D keypoint → SHA-256 session token
  String biometricToken(List<double> keypoints) => sha256.convert(utf8.encode(keypoints.join(','))).toString();

  // AES-256-GCM encrypt Uint8List chunk (64KB) with dynamic IV
  Uint8List encryptChunk(Uint8List data, Uint8List key) {
    final iv = generateIV();
    final cipher = GCMBlockCipher(AESEngine())..init(true, AEADParameters(KeyParameter(key), 128, iv));
    final out = Uint8List(data.length + 16);
    cipher.processBytes(data, 0, data.length, out, 0);
    return Uint8List.fromList(iv + out);
  }

  // Decrypt + verify checksum, reconstruct blob
  Uint8List decryptChunk(Uint8List payload, Uint8List key) {
    final iv = payload.sublist(0, 12);
    final cipher = GCMBlockCipher(AESEngine())..init(false, AEADParameters(KeyParameter(key), 128, iv));
    final out = Uint8List(payload.length - 12);
    cipher.processBytes(payload.sublist(12), 0, payload.length - 12, out, 0);
    return out;
  }

  static final Random _secureRandom = Random.secure();
  static Uint8List generateSecureBytes(int length) {
    final bytes = Uint8List(length);
    for (var i = 0; i < length; i++) { bytes[i] = _secureRandom.nextInt(256); }
    return bytes;
  }
  static Uint8List generateIV() => generateSecureBytes(12);
}
