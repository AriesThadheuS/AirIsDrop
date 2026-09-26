import 'dart:async';
import 'package:flutter/foundation.dart';
import '../core/services/ultrasonic_acoustic_service.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// UltrasonicService — 18.5kHz - 20.0kHz Ultrasonic Chirp Signal Service
/// Parity adapter for both Web Audio API and Android Native Audio Stream
/// ─────────────────────────────────────────────────────────────────────────────
class UltrasonicService {
  static final UltrasonicService _instance = UltrasonicService._internal();
  factory UltrasonicService() => _instance;
  UltrasonicService._internal();

  final UltrasonicAcousticService _coreAcoustic = UltrasonicAcousticService();

  bool get isTransmitting => _coreAcoustic.isTransmitting;
  bool get isListening => _coreAcoustic.isListening;

  /// Start Ultrasonic FSK Chirp Signal Transmission (18.5kHz - 20.0kHz)
  Future<void> startChirpTransmitter({
    required String sessionId,
    required String otpPin,
  }) async {
    debugPrint('[UltrasonicService] 🔊 Starting 18.5kHz-20.0kHz Ultrasonic Chirp (Session: $sessionId)');
    await _coreAcoustic.startTransmitter(
      sessionId: sessionId,
      pin: otpPin,
    );
  }

  /// Stop Ultrasonic Chirp Transmission
  Future<void> stopChirpTransmitter() async {
    debugPrint('[UltrasonicService] 🔇 Stopping Ultrasonic Chirp Transmitter');
    await _coreAcoustic.stopTransmitter();
  }

  /// Start Ultrasonic Acoustic Signal Receiver (FFT Spectrograph Peak Listening)
  Future<void> startChirpReceiver({
    required String sessionId,
    double? latitude,
    double? longitude,
    required Function(bool verified, String? message) onVerified,
  }) async {
    debugPrint('[UltrasonicService] 🎙️ Starting Ultrasonic Spectrograph Peak Listener (18.5kHz-20.0kHz)');
    await _coreAcoustic.startReceiver(
      sessionId: sessionId,
      lat: latitude,
      lon: longitude,
      onVerified: onVerified,
    );
  }

  /// Stop Ultrasonic Acoustic Receiver
  Future<void> stopChirpReceiver() async {
    debugPrint('[UltrasonicService] 🎙️ Stopping Ultrasonic Acoustic Receiver');
    await _coreAcoustic.stopReceiver();
  }

  /// Enforce Hardware Mutual Exclusion & Release Audio Resources
  Future<void> stopAllAudio() async {
    await _coreAcoustic.stopAll();
  }
}
