import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

// ─────────────────────────────────────────────────────────────────────────────
// CameraPermissionDeniedBanner
//
// Graceful UI overlay when browser denies camera access.
// Provides clear instructions and auto-retry capability.
// ─────────────────────────────────────────────────────────────────────────────

class CameraPermissionDeniedBanner extends StatefulWidget {
  final VoidCallback onRetry;
  final VoidCallback onDismiss;

  const CameraPermissionDeniedBanner({
    required this.onRetry,
    required this.onDismiss,
    Key? key,
  }) : super(key: key);

  @override
  State<CameraPermissionDeniedBanner> createState() =>
      _CameraPermissionDeniedBannerState();
}

class _CameraPermissionDeniedBannerState
    extends State<CameraPermissionDeniedBanner> with TickerProviderStateMixin {
  late AnimationController _slideAnim;
  late Animation<Offset> _slideTransition;

  @override
  void initState() {
    super.initState();
    _slideAnim = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 400),
    );
    _slideTransition = Tween<Offset>(
      begin: const Offset(0, -1),
      end: Offset.zero,
    ).animate(CurvedAnimation(parent: _slideAnim, curve: Curves.easeOut));
    _slideAnim.forward();
  }

  @override
  void dispose() {
    _slideAnim.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return SlideTransition(
      position: _slideTransition,
      child: Container(
        width: double.infinity,
        decoration: BoxDecoration(
          gradient: LinearGradient(
            colors: [
              const Color(0xFFDC2626).withValues(alpha: 0.95),
              const Color(0xFFB91C1C).withValues(alpha: 0.95),
            ],
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
          ),
          borderRadius: BorderRadius.circular(12),
          boxShadow: [
            BoxShadow(
              color: Colors.red.withValues(alpha: 0.3),
              blurRadius: 12,
              spreadRadius: 2,
            ),
          ],
        ),
        padding: const EdgeInsets.all(16),
        margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            // ── Header ────────────────────────────────────────────────────────
            Row(
              children: [
                const Icon(
                  Icons.lock_outline,
                  color: Colors.white,
                  size: 24,
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Text(
                    'Camera Access Required',
                    style: GoogleFonts.jetBrainsMono(
                      color: Colors.white,
                      fontSize: 16,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                ),
                IconButton(
                  onPressed: widget.onDismiss,
                  icon: const Icon(Icons.close, color: Colors.white),
                  tooltip: 'Dismiss',
                ),
              ],
            ),

            const SizedBox(height: 12),

            // ── Instructions ──────────────────────────────────────────────────
            Text(
              'Hand Registration requires camera access. Please enable it:',
              style: GoogleFonts.jetBrainsMono(
                color: Colors.white.withValues(alpha: 0.9),
                fontSize: 13,
              ),
            ),

            const SizedBox(height: 12),

            // ── Steps ────────────────────────────────────────────────────────
            Container(
              decoration: BoxDecoration(
                color: Colors.black.withValues(alpha: 0.2),
                borderRadius: BorderRadius.circular(8),
              ),
              padding: const EdgeInsets.all(12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  _buildStep(
                    number: '1',
                    text: 'Click the camera icon 📷 in the browser address bar',
                  ),
                  const SizedBox(height: 8),
                  _buildStep(
                    number: '2',
                    text: 'Select "Allow" or "Always allow" for airisdrop.web.app',
                  ),
                  const SizedBox(height: 8),
                  _buildStep(
                    number: '3',
                    text: 'Click the [Retry Camera] button below',
                  ),
                ],
              ),
            ),

            const SizedBox(height: 16),

            // ── Action Buttons ────────────────────────────────────────────────
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Expanded(
                  child: ElevatedButton.icon(
                    onPressed: widget.onDismiss,
                    icon: const Icon(Icons.arrow_back),
                    label: const Text('Back'),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: Colors.white.withValues(alpha: 0.2),
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(vertical: 12),
                    ),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: ElevatedButton.icon(
                    onPressed: widget.onRetry,
                    icon: const Icon(Icons.retry),
                    label: const Text('Retry Camera'),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: Colors.white,
                      foregroundColor: const Color(0xFFDC2626),
                      padding: const EdgeInsets.symmetric(vertical: 12),
                    ),
                  ),
                ),
              ],
            ),

            const SizedBox(height: 12),

            // ── Help Text ─────────────────────────────────────────────────────
            Text(
              '💡 If you still don\'t see a prompt, try: Settings → Privacy → Camera → Enable for this site',
              style: GoogleFonts.jetBrainsMono(
                color: Colors.white.withValues(alpha: 0.7),
                fontSize: 11,
                fontStyle: FontStyle.italic,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildStep({required String number, required String text}) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: 28,
          height: 28,
          decoration: BoxDecoration(
            color: Colors.white.withValues(alpha: 0.9),
            shape: BoxShape.circle,
          ),
          child: Center(
            child: Text(
              number,
              style: GoogleFonts.jetBrainsMono(
                color: const Color(0xFFDC2626),
                fontWeight: FontWeight.bold,
              ),
            ),
          ),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Padding(
            padding: const EdgeInsets.only(top: 4.0),
            child: Text(
              text,
              style: GoogleFonts.jetBrainsMono(
                color: Colors.white.withValues(alpha: 0.85),
                fontSize: 12,
              ),
            ),
          ),
        ),
      ],
    );
  }
}
