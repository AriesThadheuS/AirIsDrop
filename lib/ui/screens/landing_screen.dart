import 'package:flutter/material.dart';
import 'dart:ui';
import 'package:air_is_drop/core/services/flutter_bridge_init.dart';
import '../theme/app_theme.dart';

class LandingScreen extends StatelessWidget {
  const LandingScreen({super.key});
  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context);
    final isNarrow = size.width < 360;
    // Responsive vertical rhythm scaled against an 844px baseline
    final gap = size.height.clamp(600.0, 950.0) / 844.0;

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
          // Ambient mesh orbs (simulated with circles)
          Positioned(
            top: -80, left: -60,
            child: Container(width: 320, height: 320,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                gradient: RadialGradient(colors: [Colors.cyan.withOpacity(0.25), Colors.transparent]),
              ),
            ),
          ),
          Positioned(
            bottom: -100, right: -80,
            child: Container(width: 400, height: 400,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                gradient: RadialGradient(colors: [Colors.indigo.withOpacity(0.2), Colors.transparent]),
              ),
            ),
          ),
          // Glass content — scroll-safe so short/mobile viewports never overflow
          SafeArea(
            child: LayoutBuilder(
              builder: (context, constraints) => SingleChildScrollView(
                child: ConstrainedBox(
                  constraints: BoxConstraints(minHeight: constraints.maxHeight),
                  child: Center(
                    child: Padding(
                      padding: EdgeInsets.symmetric(
                        horizontal: isNarrow ? 12 : 16,
                        vertical: size.height < 700 ? 24 : 48,
                      ),
                      child: GlassmorphicContainer(
                        padding: EdgeInsets.symmetric(
                          horizontal: isNarrow ? 24 : 36,
                          vertical: size.height < 700 ? 28 : 48,
                        ),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          crossAxisAlignment: CrossAxisAlignment.center,
                          children: [
                            // Glowing biometric ring — explicitly centered
                            Center(
                              child: Container(
                                width: 120, height: 120,
                                decoration: BoxDecoration(
                                  shape: BoxShape.circle,
                                  gradient: const RadialGradient(
                                    center: Alignment.center,
                                    radius: 0.7,
                                    colors: [Color(0xFF6366F1), Color(0xFF0284C7), Color(0xFF030712)],
                                  ),
                                  boxShadow: [
                                    BoxShadow(color: const Color(0xFF6366F1).withOpacity(0.5), blurRadius: 40, spreadRadius: 8),
                                    BoxShadow(color: const Color(0xFF06B6D4).withOpacity(0.3), blurRadius: 60, spreadRadius: 4),
                                  ],
                                ),
                                child: const Icon(Icons.fingerprint, size: 56, color: Colors.white),
                              ),
                            ),
                            SizedBox(height: 28 * gap),
                            // Title scales down instead of overflowing on narrow screens
                            FittedBox(
                              fit: BoxFit.scaleDown,
                              child: ShaderMask(
                                shaderCallback: (bounds) => const LinearGradient(
                                  colors: [Color(0xFF6366F1), Color(0xFF06B6D4), Color(0xFF10B981)],
                                ).createShader(bounds),
                                child: const Text(
                                  "AIR IS DROP",
                                  style: TextStyle(fontSize: 36, fontWeight: FontWeight.w900, letterSpacing: 6, color: Colors.white),
                                ),
                              ),
                            ),
                            SizedBox(height: 14 * gap),
                            const Text(
                              "Zero-Knowledge Biometric P2P Transfer",
                              style: TextStyle(fontSize: 16, color: Colors.white70, letterSpacing: 1.5),
                              textAlign: TextAlign.center,
                            ),
                            SizedBox(height: 36 * gap),
                            // Magnetic CTA — double.infinity capped at 360px, centered
                            ConstrainedBox(
                              constraints: const BoxConstraints(maxWidth: 360),
                              child: SizedBox(
                                width: double.infinity,
                                child: ElevatedButton(
                                  onPressed: () async {
                                    try {
                                      // Initialize Web Bridge / Auth in non-blocking background task
                                      // Use BridgeMode.sender as default; provide fallback userId/sessionId
                                      await FlutterBridgeInit.initialize(
                                        mode: BridgeMode.sender,
                                        userId: 'guest-${DateTime.now().millisecondsSinceEpoch}',
                                        sessionId: 'session-${DateTime.now().millisecondsSinceEpoch}',
                                      );

                                      // Perform seamless navigation to Main / Home screen
                                      if (context.mounted) {
                                        Navigator.of(context).pushReplacementNamed('/home'); // Or push to MainScreen()
                                      }
                                    } catch (e) {
                                      debugPrint('Navigation/bridge error: $e');
                                      // Even if bridge init fails, navigate home
                                      if (context.mounted) {
                                        Navigator.of(context).pushReplacementNamed('/home');
                                      }
                                    }
                                  },
                                  style: ElevatedButton.styleFrom(
                                    backgroundColor: const Color(0xFF6366F1).withOpacity(0.9),
                                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                                    padding: const EdgeInsets.symmetric(horizontal: 36, vertical: 16),
                                    elevation: 16,
                                    shadowColor: const Color(0xFF6366F1),
                                    visualDensity: VisualDensity.comfortable,
                                  ),
                                  child: const Text(
                                    "ENTER SECURE SPACE",
                                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.bold, letterSpacing: 2, color: Colors.white),
                                  ),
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
        color: AppTheme.glassFill, // dark sapphire @15% alpha
        borderRadius: BorderRadius.circular(24),
        border: Border.all(color: AppTheme.glassBorder, width: 1.2),
        boxShadow: [
          BoxShadow(color: const Color(0xFF6366F1).withOpacity(0.15), blurRadius: 24, spreadRadius: 4),
          BoxShadow(color: const Color(0xFF0284C7).withOpacity(0.1), blurRadius: 40, spreadRadius: 2),
        ],
      ),
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 10, sigmaY: 10),
        child: child,
      ),
    );
  }
}
