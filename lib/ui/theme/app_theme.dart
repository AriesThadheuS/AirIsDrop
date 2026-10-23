import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

/// ─────────────────────────────────────────────────────────────────────────────
/// AppTheme — World-Class Cinematic Cyberpunk Glassmorphic Design System
/// ─────────────────────────────────────────────────────────────────────────────
/// Palette Specs:
///   • Background Canvas: Deep Midnight Sapphire (#050811)
///   • Primary Glow:      Electric Blue (#0066FF) with 32px radial blur
///   • Neon Accents:      Cyber Cyan (#00F0FF) for spatial indicators & landmarks
///   • Glassmorphic Cards: rgba(15, 23, 42, 0.65) + 24px blur + 1px cyan/blue border
/// ─────────────────────────────────────────────────────────────────────────────
class AppTheme {
  AppTheme._();

  // Colors
  static const Color bgCanvas          = Color(0xFF050811); // Deep Midnight Sapphire
  static const Color bgSurface         = Color(0xFF0B1120); // Dark Sapphire Surface
  static const Color bgGlass           = Color(0xA60F172A); // rgba(15, 23, 42, 0.65)
  static const Color electricBlue      = Color(0xFF0066FF); // Primary Electric Blue
  static const Color cyberCyan          = Color(0xFF00F0FF); // Neon Cyber Cyan
  static const Color laserPurple       = Color(0xFF7B2CBF); // Neon Purple Accent
  static const Color glassBorder       = Color(0x400066FF); // 1px border rgba(0, 102, 255, 0.25)
  static const Color cyanBorder        = Color(0x4000F0FF); // 1px cyan border
  static const Color textPrimary       = Color(0xFFF8FAFC); // High Contrast White
  static const Color textSecondary     = Color(0xFF94A3B8); // Slate Secondary
  static const Color cardGlow          = Color(0x590066FF); // 0 0 32px rgba(0, 102, 255, 0.35)

  // Glass fill — frosted white @ 15% alpha over dark canvas (WCAG AA verified)
  static Color get glassFill => Colors.white.withValues(alpha: 0.15);

  // Glassmorphic backdrop blur sigma (spec: 16px)
  static const double glassBlur = 16.0;

  /// Shared glassmorphic text-field decoration — Electric Cyan focus ring (1.5px),
  /// fill @6% white, 48dp-min touch targets, muted #94A3B8 labels.
  static InputDecoration glassInput({
    String? labelText,
    String? hintText,
    IconData? prefixIcon,
    Widget? suffixIcon,
    String? counterText,
  }) {
    return InputDecoration(
      labelText: labelText,
      hintText: hintText,
      counterText: counterText,
      labelStyle: const TextStyle(color: textSecondary, fontSize: 12),
      hintStyle: const TextStyle(color: Colors.white24),
      prefixIcon: prefixIcon != null ? Icon(prefixIcon, color: cyberCyan, size: 20) : null,
      suffixIcon: suffixIcon,
      filled: true,
      fillColor: Colors.white.withValues(alpha: 0.06),
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(12),
        borderSide: BorderSide.none,
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(12),
        borderSide: const BorderSide(color: Colors.white24),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(12),
        borderSide: const BorderSide(color: cyberCyan, width: 1.5),
      ),
      errorBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(12),
        borderSide: const BorderSide(color: Colors.redAccent),
      ),
      focusedErrorBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(12),
        borderSide: const BorderSide(color: Colors.redAccent, width: 1.5),
      ),
    );
  }

  // Box Shadows
  static List<BoxShadow> get electricGlow => [
    BoxShadow(
      color: electricBlue.withValues(alpha: 0.35),
      blurRadius: 32,
      spreadRadius: 2,
    ),
  ];

  static List<BoxShadow> get cyanGlow => [
    BoxShadow(
      color: cyberCyan.withValues(alpha: 0.40),
      blurRadius: 24,
      spreadRadius: 1,
    ),
  ];

  static List<BoxShadow> get glassShadow => [
    BoxShadow(
      color: Colors.black.withValues(alpha: 0.50),
      blurRadius: 24,
      offset: const Offset(0, 8),
    ),
    BoxShadow(
      color: electricBlue.withValues(alpha: 0.15),
      blurRadius: 32,
    ),
  ];

  // Glassmorphic Decoration helper
  static BoxDecoration glassDecoration({
    Color? backgroundColor,
    Color? borderColor,
    double borderRadius = 20.0,
    bool isGlowing = false,
  }) {
    return BoxDecoration(
      color: backgroundColor ?? bgGlass,
      borderRadius: BorderRadius.circular(borderRadius),
      border: Border.all(
        color: borderColor ?? glassBorder,
        width: 1.2,
      ),
      boxShadow: isGlowing ? electricGlow : glassShadow,
    );
  }

  // Theme Data
  static ThemeData get darkTheme {
    return ThemeData.dark().copyWith(
      scaffoldBackgroundColor: bgCanvas,
      colorScheme: const ColorScheme.dark(
        primary: electricBlue,
        secondary: cyberCyan,
        surface: bgSurface,
        error: Color(0xFFFF4444),
      ),
      textTheme: GoogleFonts.interTextTheme(ThemeData.dark().textTheme),
      appBarTheme: const AppBarTheme(
        backgroundColor: bgSurface,
        elevation: 0,
      ),
    );
  }
}