import 'package:flutter/material.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// ThemeService — Global Light/Dark Mode Manager
/// Electric Blue #0066FF / Sapphire Palette
/// ─────────────────────────────────────────────────────────────────────────────
class ThemeService extends ChangeNotifier {
  static final ThemeService _instance = ThemeService._internal();
  factory ThemeService() => _instance;
  ThemeService._internal();

  bool _isDarkMode = true;
  bool get isDarkMode => _isDarkMode;

  void toggleTheme() {
    _isDarkMode = !_isDarkMode;
    notifyListeners();
  }

  void setDarkMode(bool dark) {
    if (_isDarkMode != dark) {
      _isDarkMode = dark;
      notifyListeners();
    }
  }

  // ── Background Tokens ────────────────────────────────────────────────────────
  // Dark: Deep Sapphire Slate  |  Light: Clean white surfaces
  Color get bgPrimary  => _isDarkMode ? const Color(0xFF0B0F19) : const Color(0xFFFFFFFF);
  Color get bgSurface  => _isDarkMode ? const Color(0xFF0F172A) : const Color(0xFFF8FAFC);
  Color get bgCard     => _isDarkMode ? const Color(0xFF111827) : const Color(0xFFF1F5F9);

  // Glassmorphic modal surface — rgba(15,23,42,0.75) equivalent
  Color get bgGlass    => _isDarkMode
      ? const Color(0xFF0F172A).withValues(alpha: 0.75)
      : const Color(0xFFFFFFFF).withValues(alpha: 0.80);

  // ── Text Tokens ──────────────────────────────────────────────────────────────
  Color get textPrimary   => _isDarkMode ? const Color(0xFFFFFFFF) : const Color(0xFF0F172A);
  Color get textSecondary => _isDarkMode ? const Color(0xFF94A3B8) : const Color(0xFF64748B);
  Color get textMuted     => _isDarkMode ? const Color(0xFF475569) : const Color(0xFF94A3B8);

  // ── Electric Blue Accent Palette ─────────────────────────────────────────────
  // Primary Electric Blue  #0066FF
  // Deep Azure / Cobalt    #1A56DB
  // Sky highlight          #3B82F6  (hover / focus rings)
  // Soft glow tint         #0066FF @18% alpha
  Color get accentBlue    => const Color(0xFF0066FF);
  Color get accentAzure   => const Color(0xFF1A56DB);   // deep azure / cobalt
  Color get accentSky     => const Color(0xFF3B82F6);   // lighter for focus rings

  /// Legacy alias — callers that used accentBlue before still resolve correctly.
  Color get accentColor   => accentBlue;
  Color get accentCyan    => accentBlue;

  // Purple accent (kept for receiver screen / biometric UI)
  Color get accentPurple  => const Color(0xFF7C3AED);

  // ── Border & Glow ────────────────────────────────────────────────────────────
  Color get border    => _isDarkMode ? const Color(0xFF1E293B) : const Color(0xFFE2E8F0);
  Color get cardGlow  => accentBlue.withValues(alpha: _isDarkMode ? 0.18 : 0.10);

  // Convenience: card/modal decoration used across screens
  BoxDecoration glassCard({
    double borderRadius = 24,
    double borderAlpha  = 0.35,
    double blurOpacity  = 0.75,
  }) {
    return BoxDecoration(
      color:        const Color(0xFF0F172A).withValues(alpha: blurOpacity),
      borderRadius: BorderRadius.circular(borderRadius),
      border:       Border.all(
        color: accentBlue.withValues(alpha: borderAlpha),
        width: 1.5,
      ),
      boxShadow: [
        BoxShadow(
          color:       accentBlue.withValues(alpha: 0.14),
          blurRadius:  40,
          spreadRadius: 2,
        ),
        BoxShadow(
          color:       Colors.black.withValues(alpha: 0.35),
          blurRadius:  20,
          offset:      const Offset(0, 8),
        ),
      ],
    );
  }
}
