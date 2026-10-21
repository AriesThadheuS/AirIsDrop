// ignore_for_file: prefer_const_literals_to_create_immutables

import 'package:flutter/material.dart';

class ProfileScreen extends StatelessWidget {
  const ProfileScreen({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(
    backgroundColor: const Color(0xFF030712),
    body: SafeArea(child: Padding(
      padding: const EdgeInsets.all(20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Text("IDENTITY & BIOMETRIC PROFILE", style: TextStyle(fontSize: 20, fontWeight: FontWeight.w900, color: Colors.white, letterSpacing: 1.5)),
          const SizedBox(height: 24),
          // Glass identity card
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 24),
            decoration: BoxDecoration(
              color: Colors.white.withOpacity(0.05),
              borderRadius: BorderRadius.circular(24),
              border: Border.all(color: Colors.white.withOpacity(0.12), width: 1.5),
              boxShadow: [
                BoxShadow(color: const Color(0xFF6366F1).withOpacity(0.15), blurRadius: 20, spreadRadius: 4),
                BoxShadow(color: const Color(0xFF0284C7).withOpacity(0.1), blurRadius: 30, spreadRadius: 2),
              ],
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(children: [
                  Container(width: 56, height: 56, decoration: BoxDecoration(shape: BoxShape.circle, gradient: const RadialGradient(colors: [Color(0xFF6366F1), Color(0xFF030712)])), child: const Icon(Icons.person, color: Colors.white)),
                  const SizedBox(width: 16),
                  Column(crossAxisAlignment: CrossAxisAlignment.start, children: [const Text("Registered User", style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: Colors.white)), const Text("Right Hand Enrolled · AES-256-GCM", style: TextStyle(fontSize: 12, color: Colors.white54))]),
                ]),
                const SizedBox(height: 16),
                const Divider(color: Colors.white12),
                const SizedBox(height: 8),
                const Text("Biometric Vector Preview", style: TextStyle(fontWeight: FontWeight.bold, color: Colors.white, fontSize: 14)),
                const SizedBox(height: 8),
                const Text("[ 0.42  -0.18  0.05 ... 0.91 ] · 21 elements · SHA-256 hash", style: TextStyle(color: Colors.white60, fontSize: 11, fontFamily: 'monospace')),
              ],
            ),
          ),
          const SizedBox(height: 32),
          const Text("Transfer History", style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold, color: Colors.white, letterSpacing: 1)),
          const SizedBox(height: 12),
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(color: Colors.white.withOpacity(0.03), borderRadius: BorderRadius.circular(16), border: Border.all(color: Colors.white.withOpacity(0.08))),
            child: Column(children: [
              Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [const Text("P2P File Transfer · 2.4 GB · 847 MB/s", style: TextStyle(color: Colors.white, fontSize: 13)), const Icon(Icons.download_done, color: Color(0xFF10B981), size: 18)]),
              const SizedBox(height: 8),
              LinearProgressIndicator(value: 1.0, backgroundColor: Colors.white.withOpacity(0.05), valueColor: const AlwaysStoppedAnimation(Color(0xFF6366F1))),
            ]),
          ),
        ],
      ),
    )),
  );
}