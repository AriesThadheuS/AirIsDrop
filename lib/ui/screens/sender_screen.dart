import 'package:flutter/material.dart';

class SenderScreen extends StatelessWidget {
  const SenderScreen({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(
    backgroundColor: const Color(0xFF030712),
    body: SafeArea(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text("SENDER COMMAND", style: TextStyle(fontSize: 26, fontWeight: FontWeight.w900, color: Colors.white, letterSpacing: 2)),
            const SizedBox(height: 6),
            const Text("Initiate an encrypted P2P biometric transfer stream.", style: TextStyle(color: Colors.white60, fontSize: 14)),
            const SizedBox(height: 32),
            // Glass dropzone
            Container(
              height: 240,
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(20),
                border: Border.all(color: const Color(0xFF6366F1).withValues(alpha: 0.4), width: 2, strokeAlign: BorderSide.strokeAlignOutside),
                gradient: LinearGradient(
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                  colors: [Colors.white.withValues(alpha: 0.04), Colors.white.withValues(alpha: 0.01)],
                ),
                boxShadow: [
                  BoxShadow(color: const Color(0xFF6366F1).withValues(alpha: 0.2), blurRadius: 24, spreadRadius: 6),
                  BoxShadow(color: const Color(0xFF0284C7).withValues(alpha: 0.1), blurRadius: 30, spreadRadius: 4),
                ],
              ),
              child: const Center(
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Icon(Icons.upload_file, size: 64, color: Color(0xFF6366F1)),
                    SizedBox(height: 16),
                    Text("DRAG FILE HERE OR SELECT FILE", style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold, letterSpacing: 2)),
                    SizedBox(height: 8),
                    Text("PDF · MP4 · ZIP · PNG · 1GB max · AES-256-GCM encrypted", style: const TextStyle(fontSize: 12, color: Colors.white70)),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 24),
            ElevatedButton(
              onPressed: () {},
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFF6366F1),
                padding: const EdgeInsets.symmetric(horizontal: 32, vertical: 16),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                elevation: 8,
                shadowColor: const Color(0xFF6366F1),
              ),
              child: const Text("INITIATE BIOMETRIC TRANSFER", style: TextStyle(fontWeight: FontWeight.bold, letterSpacing: 2)),
            ),
          ],
        ),
      ),
    ),
  );
}