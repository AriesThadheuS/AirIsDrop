import 'dart:ui';
import 'package:flutter/material.dart';

enum BiometricToastType { success, error, warning, info }

class BiometricToast {
  static void show(
    BuildContext context, {
    required String message,
    required BiometricToastType type,
    Duration duration = const Duration(seconds: 3),
  }) {
    final overlay = Overlay.maybeOf(context);
    if (overlay == null) return;

    late OverlayEntry overlayEntry;

    Color borderColor;
    Color iconColor;
    IconData iconData;

    switch (type) {
      case BiometricToastType.success:
        borderColor = const Color(0xFF10B981);
        iconColor = const Color(0xFF34D399);
        iconData = Icons.check_circle_outline;
        break;
      case BiometricToastType.error:
        borderColor = const Color(0xFFEF4444);
        iconColor = const Color(0xFFF87171);
        iconData = Icons.error_outline;
        break;
      case BiometricToastType.warning:
        borderColor = const Color(0xFFF59E0B);
        iconColor = const Color(0xFFFBBF24);
        iconData = Icons.warning_amber_rounded;
        break;
      case BiometricToastType.info:
        borderColor = const Color(0xFF6366F1);
        iconColor = const Color(0xFF818CF8);
        iconData = Icons.info_outline;
        break;
    }

    overlayEntry = OverlayEntry(
      builder: (context) => Positioned(
        top: 50.0,
        left: 20.0,
        right: 20.0,
        child: Material(
          color: Colors.transparent,
          child: ClipRRect(
            borderRadius: BorderRadius.circular(16),
            child: BackdropFilter(
              filter: ImageFilter.blur(sigmaX: 12, sigmaY: 12),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
                decoration: BoxDecoration(
                  color: const Color(0xFF0F172A).withValues(alpha: 0.85),
                  borderRadius: BorderRadius.circular(16),
                  border: Border.all(color: borderColor.withValues(alpha: 0.6), width: 1.5),
                  boxShadow: [
                    BoxShadow(
                      color: borderColor.withValues(alpha: 0.2),
                      blurRadius: 16,
                      spreadRadius: 2,
                    ),
                  ],
                ),
                child: Row(
                  children: [
                    Icon(iconData, color: iconColor, size: 24),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Text(
                        message,
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 13,
                          fontWeight: FontWeight.w500,
                          height: 1.3,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );

    overlay.insert(overlayEntry);
    Future.delayed(duration, () {
      if (overlayEntry.mounted) {
        overlayEntry.remove();
      }
    });
  }
}