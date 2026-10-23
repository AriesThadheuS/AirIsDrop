import 'package:flutter/material.dart';
import '../theme/app_theme.dart';

class LoginScreen extends StatelessWidget {
  const LoginScreen({super.key});
  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFF030712),
      // Scroll-safe centered layout — prevents overflow on short viewports / keyboard
      body: SafeArea(
        child: LayoutBuilder(
          builder: (context, constraints) => SingleChildScrollView(
            child: ConstrainedBox(
              constraints: BoxConstraints(minHeight: constraints.maxHeight),
              child: Center(
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 24),
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 420),
                    child: GlassmorphicContainer(
                      child: Column(mainAxisSize: MainAxisSize.min, children: [
                        Icon(Icons.shield_moon, size: 72, color: Color(0xFF6366F1)),
                        SizedBox(height: 20),
                        Text("SECURE ACCESS GATEWAY",
                            style: TextStyle(fontSize: 22, fontWeight: FontWeight.bold, color: Colors.white, letterSpacing: 2),
                            textAlign: TextAlign.center),
                        SizedBox(height: 8),
                        Text("Authenticated via biometric session token",
                            style: TextStyle(color: Colors.white54, fontSize: 14), textAlign: TextAlign.center),
                        SizedBox(height: 24),
                        // Full-width CTA (capped by the 420px card), never overflows
                        SizedBox(
                          width: double.infinity,
                          child: ElevatedButton(
                            style: ElevatedButton.styleFrom(
                              backgroundColor: const Color(0xFF6366F1),
                              padding: const EdgeInsets.symmetric(vertical: 14),
                              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                            ),
                            onPressed: () {},
                            child: const Text("UNLOCK", style: TextStyle(fontWeight: FontWeight.bold, letterSpacing: 3)),
                          ),
                        ),
                      ]),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class GlassmorphicContainer extends StatelessWidget {
  final Widget child;
  const GlassmorphicContainer({super.key, required this.child});
  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 32, vertical: 32),
    decoration: BoxDecoration(
      color: AppTheme.glassFill, // dark sapphire @15% alpha
      borderRadius: BorderRadius.circular(24),
      border: Border.all(color: AppTheme.glassBorder, width: 1.2),
      boxShadow: [BoxShadow(color: const Color(0xFF6366F1).withOpacity(0.15), blurRadius: 20, spreadRadius: 4)],
    ),
    child: child,
  );
}
