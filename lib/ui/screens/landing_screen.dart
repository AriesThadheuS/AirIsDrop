import 'package:flutter/material.dart';
import 'dart:ui';

class LandingScreen extends StatelessWidget {
  const LandingScreen({super.key});
  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFF030712),
      body: Stack(
        fit: StackFit.expand,
        children: [
          // Deep space gradient mesh
          Container(
            decoration: const BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [
                  Color(0xFF030712),
                  Color(0xFF0F172A),
                  Color(0xFF1E1B4B),
                  Color(0xFF0284C7),
                ],
                stops: [0.0, 0.45, 0.7, 1.0],
              ),
            ),
          ),
          // Animated ambient mesh orbs (simulated with circles)
          Positioned(
            top: -80, left: -60,
            child: Container(width: 320, height: 320,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                gradient: RadialGradient(colors: [Colors.cyan.withValues(alpha: 0.25), Colors.transparent]),
              ),
            ),
          ),
          Positioned(
            bottom: -100, right: -80,
            child: Container(width: 400, height: 400,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                gradient: RadialGradient(colors: [Colors.indigo.withValues(alpha: 0.2), Colors.transparent]),
              ),
            ),
          ),
          // Glass content
          Center(
            child: GlassmorphicContainer(
              padding: const EdgeInsets.symmetric(horizontal: 36, vertical: 48),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
                  // Glowing biometric ring / holographic circle (simulated)
                  Container(
                    width: 120, height: 120,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      gradient: const RadialGradient(
                        center: Alignment.center,
                        radius: 0.7,
                        colors: [Color(0xFF6366F1), Color(0xFF0284C7), Color(0xFF030712)],
                      ),
                      boxShadow: [
                        BoxShadow(color: const Color(0xFF6366F1).withValues(alpha: 0.5), blurRadius: 40, spreadRadius: 8),
                        BoxShadow(color: const Color(0xFF06B6D4).withValues(alpha: 0.3), blurRadius: 60, spreadRadius: 4),
                      ],
                    ),
                    child: const Icon(Icons.fingerprint, size: 56, color: Colors.white),
                  ),
                  const SizedBox(height: 28),
                  ShaderMask(
                    shaderCallback: (bounds) => const LinearGradient(
                      colors: [Color(0xFF6366F1), Color(0xFF06B6D4), Color(0xFF10B981)],
                    ).createShader(bounds),
                    child: const Text(
                      "AIR IS DROP",
                      style: TextStyle(fontSize: 36, fontWeight: FontWeight.w900, letterSpacing: 6, color: Colors.white),
                    ),
                  ),
                  const SizedBox(height: 14),
                  const Text(
                    "Zero-Knowledge Biometric P2P Transfer",
                    style: TextStyle(fontSize: 16, color: Colors.white70, letterSpacing: 1.5),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 36),
                  // Magnetic CTA
                  ElevatedButton(
                    onPressed: () {},
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFF6366F1).withValues(alpha: 0.9),
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                      padding: const EdgeInsets.symmetric(horizontal: 36, vertical: 16),
                      elevation: 16,
                      shadowColor: const Color(0xFF6366F1),
                    ),
                    child: const Text(
                      "ENTER SECURE SPACE",
                      style: TextStyle(fontSize: 15, fontWeight: FontWeight.bold, letterSpacing: 2, color: Colors.white),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

// Glass container helper for reuse
class GlassmorphicContainer extends StatelessWidget {
  final Widget child;
  final EdgeInsetsGeometry padding;
  const GlassmorphicContainer({super.key, required this.child, this.padding = const EdgeInsets.all(24)});
  @override
  Widget build(BuildContext context) {
    return Container(
      padding: padding,
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.05),
        borderRadius: BorderRadius.circular(24),
        border: Border.all(color: Colors.white.withValues(alpha: 0.12), width: 1.5),
        boxShadow: [
          BoxShadow(color: const Color(0xFF6366F1).withValues(alpha: 0.15), blurRadius: 24, spreadRadius: 4),
          BoxShadow(color: const Color(0xFF0284C7).withValues(alpha: 0.1), blurRadius: 40, spreadRadius: 2),
        ],
        backgroundBlendMode: BlendMode.overlay,
      ),
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 16, sigmaY: 16),
        child: child,
      ),
    );
  }
}