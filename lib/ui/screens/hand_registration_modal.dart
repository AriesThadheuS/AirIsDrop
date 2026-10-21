// ignore_for_file: prefer_const_literals_to_create_immutables
import 'package:flutter/material.dart';

class HandRegistrationModal extends StatefulWidget {
  const HandRegistrationModal({super.key});
  @override
  State<HandRegistrationModal> createState() => _HandRegistrationModalState();
}

class _HandRegistrationModalState extends State<HandRegistrationModal> with SingleTickerProviderStateMixin {
  int tab = 0; // 0=Live Scan, 1=Upload
  String handDetected = '';
  bool analyzing = false;

  // Design spec: Glassmorphic dual-tab modal with animated indicator slide;
  // interactive hand skeleton overlay (21 neon nodes + wrist-to-MCP line);
  // breath animation: 2s ease-in-out pulse loop on skeleton nodes.
  @override
  Widget build(BuildContext context) {
    return Dialog(
      backgroundColor: Colors.white.withOpacity(0.15),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
      child: Container(
        width: 520,
        padding: const EdgeInsets.all(24),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(24),
          gradient: LinearGradient(colors: [Colors.white.withOpacity(0.2), Colors.white.withOpacity(0.05)]),
          border: Border.all(color: Colors.white.withOpacity(0.3)),
          boxShadow: [BoxShadow(color: Colors.black.withOpacity(0.1), blurRadius: 20, spreadRadius: 4)],
        ),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Text('Hand Biometric Registration', style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.bold, color: Colors.black87)),
          const SizedBox(height: 12),
          Row(children: [
            Expanded(child: _tabButton('Live Camera Scan', 0)),
            Expanded(child: _tabButton('Upload Registration', 1)),
          ]),
          const SizedBox(height: 16),
          if (tab == 0) ...[
            Container(height: 200, decoration: BoxDecoration(borderRadius: BorderRadius.circular(16), color: Colors.black12), child: const Center(child: Text('Live Camera Viewport + Skeleton Overlay'))),
            const SizedBox(height: 8),
            Text('Handedness: $handDetected', style: const TextStyle(fontWeight: FontWeight.w600)),
            const SizedBox(height: 8),
            LinearProgressIndicator(value: 0.65, backgroundColor: Colors.black12, valueColor: const AlwaysStoppedAnimation(Colors.greenAccent)),
            const SizedBox(height: 8),
            const Text('Progress: Open Hand → Closed Hand'),
          ] else ...[
            Container(height: 160, decoration: BoxDecoration(borderRadius: BorderRadius.circular(16), border: Border.all(color: Colors.white54)), child: const Center(child: Text('Upload 2 images (Open & Closed) OR 1 video'))),
            const SizedBox(height: 8),
            ElevatedButton.icon(onPressed: () {}, icon: const Icon(Icons.upload_file), label: const Text('Select Images / Video')),
            if (analyzing)
              Column(children: [
                const SizedBox(height: 12),
                const CircularProgressIndicator(),
                const SizedBox(height: 8),
                const Text('Analyzing Biometric Features & Hand Geometry...'),
              ]),
          ],
        ]),
      ),
    );
  }

  Widget _tabButton(String label, int index) => GestureDetector(
        onTap: () => setState(() => tab = index),
        child: Container(
          padding: const EdgeInsets.symmetric(vertical: 10),
          decoration: BoxDecoration(
            color: tab == index ? Colors.green.withOpacity(0.25) : Colors.transparent,
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: tab == index ? Colors.green : Colors.transparent),
          ),
          child: Center(child: Text(label, style: TextStyle(color: tab == index ? Colors.green : Colors.black54, fontWeight: FontWeight.w600))),
        ),
      );
}