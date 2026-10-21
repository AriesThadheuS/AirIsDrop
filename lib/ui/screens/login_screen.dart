import 'package:flutter/material.dart';

class LoginScreen extends StatelessWidget {
  const LoginScreen({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(
    backgroundColor: const Color(0xFF030712),
    body: Center(
      child: GlassmorphicContainer(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const Icon(Icons.shield_moon, size: 72, color: Color(0xFF6366F1)),
          const SizedBox(height: 20),
          const Text("SECURE ACCESS GATEWAY", style: TextStyle(fontSize: 22, fontWeight: FontWeight.bold, color: Colors.white, letterSpacing: 2)),
          const SizedBox(height: 8),
          const Text("Authenticated via biometric session token", style: TextStyle(color: Colors.white54, fontSize: 14)),
          const SizedBox(height: 24),
          SizedBox(width: 280, child: ElevatedButton(
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFF6366F1), padding: const EdgeInsets.symmetric(vertical: 14),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
            ),
            onPressed: () {},
            child: const Text("UNLOCK", style: TextStyle(fontWeight: FontWeight.bold, letterSpacing: 3)),
          )),
        ]),
      ),
    ),
  );
}

class GlassmorphicContainer extends StatelessWidget {
  final Widget child;
  const GlassmorphicContainer({super.key, required this.child});
  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 32, vertical: 32),
    decoration: BoxDecoration(
      color: Colors.white.withValues(alpha: 0.05),
      borderRadius: BorderRadius.circular(24),
      border: Border.all(color: Colors.white.withValues(alpha: 0.12), width: 1.5),
      boxShadow: [BoxShadow(color: const Color(0xFF6366F1).withValues(alpha: 0.15), blurRadius: 20, spreadRadius: 4)],
    ),
    child: child,
  );
}