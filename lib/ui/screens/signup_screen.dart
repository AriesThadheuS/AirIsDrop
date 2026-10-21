import 'package:flutter/material.dart';

class SignupScreen extends StatelessWidget {
  const SignupScreen({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(
    backgroundColor: const Color(0xFF030712),
    body: Center(
      child: GlassmorphicCard(
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text("CREATE ENCRYPTED IDENTITY", style: TextStyle(fontSize: 20, fontWeight: FontWeight.w900, color: Colors.white, letterSpacing: 1.5)),
          const SizedBox(height: 8),
          const Text("Register your biometric profile for zero-knowledge P2P transfers.", style: TextStyle(color: Colors.white60, fontSize: 13)),
          const SizedBox(height: 28),
          const TextField(decoration: InputDecoration(labelText: "Full Name", labelStyle: TextStyle(color: Colors.white70))),
          const SizedBox(height: 12),
          const TextField(decoration: InputDecoration(labelText: "Secure Email", labelStyle: TextStyle(color: Colors.white70))),
          const SizedBox(height: 20),
          ElevatedButton(onPressed: () {}, child: const Text("ENROLL BIOMETRY")),
        ]),
      ),
    ),
  );
}

class GlassmorphicCard extends StatelessWidget {
  final Widget child;
  const GlassmorphicCard({super.key, required this.child});
  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 28),
    decoration: BoxDecoration(
      color: Colors.white.withValues(alpha: 0.06),
      borderRadius: BorderRadius.circular(20),
      border: Border.all(color: Colors.white.withValues(alpha: 0.1), width: 1.5),
      boxShadow: [BoxShadow(color: const Color(0xFF6366F1).withValues(alpha: 0.1), blurRadius: 20, spreadRadius: 2)],
    ),
    child: child,
  );
}