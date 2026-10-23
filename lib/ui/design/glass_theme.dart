import 'package:flutter/material.dart';
/// Glass gradient layers — dark-mode cyberpunk accents:
///   Neon Purple  (0xFF7B2CBF) → Electric Cyan (0xFF00F0FF)
final glass = LinearGradient(colors: [
  const Color(0xFF7B2CBF).withValues(alpha: 0.15),
  const Color(0xFF00F0FF).withValues(alpha: 0.10),
]);