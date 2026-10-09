// ignore_for_file: avoid_web_libraries_in_flutter, deprecated_member_use

import 'dart:async';
import 'dart:math';
import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '../../core/gesture_fsm.dart';
import '../../core/normalization.dart';
import '../../core/services/biometric_interop.dart';
import '../../core/services/theme_service.dart';
import '../mediapipe_controller.dart';
import '../hand_landmark_painter.dart';

// ─────────────────────────────────────────────────────────────────────────────
// HandRegistrationModalWizard — Manual Biometric Capture UI
// 🔴 STEP 1: Align Open Hand ✋🏻 → User clicks "Capture Step 1 ✋🏻"
// 🔴 STEP 2: Align Closed Fist ✊🏻 → User clicks "Capture Step 2 & Save ✊🏻"
// ─────────────────────────────────────────────────────────────────────────────

enum _RegistrationStep {
  step1OpenPalm,      // User should align open hand
  step1Capturing,     // Collecting 5 stable frames for Step 1
  step2ClosedFist,    // User should align closed fist
  step2Capturing,     // Collecting 5 stable frames for Step 2
  complete,           // Registration successful
}

class HandRegistrationModalWizard extends StatefulWidget {
  /// Real-time 21-point landmarks from MediaPipe (ValueNotifier for direct listening)
  final ValueNotifier<List<Landmark3D>?> landmarkNotifier;

  /// Called when registration completes successfully with the final biometric vector
  final ValueChanged<List<double>> onRegistrationComplete;

  /// Called if user cancels or error occurs
  final VoidCallback onCancel;

  /// Biometric service for vector extraction and enrollment
  final BiometricInteropService biometrics;

  /// Theme service for colors
  final ThemeService theme;

  const HandRegistrationModalWizard({
    required this.landmarkNotifier,
    required this.onRegistrationComplete,
    required this.onCancel,
    required this.biometrics,
    required this.theme,
    super.key,
  });

  @override
  State<HandRegistrationModalWizard> createState() =>
      _HandRegistrationModalWizardState();
}

class _HandRegistrationModalWizardState
    extends State<HandRegistrationModalWizard>
    with SingleTickerProviderStateMixin {

  late AnimationController _pulseAnim;

  _RegistrationStep _step = _RegistrationStep.step1OpenPalm;
  
  // Step 1 capture progress (0-5 stable frames needed)
  int _step1FramesCollected = 0;
  List<double>? _step1Vector;
  
  // Step 2 capture progress (0-5 stable frames needed)
  int _step2FramesCollected = 0;
  List<double>? _step2Vector;
  
  // Current frame display
  List<Landmark3D>? _currentLandmarks;
  double _currentRatio = 0.0;
  String _detectionFeedback = '';
  
  // Timing
  Timer? _captureTimeoutTimer;
  int _captureElapsedSeconds = 0;

  @override
  void initState() {
    super.initState();
    
    _pulseAnim = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1500),
    )..repeat(reverse: true);

    // Listen to landmark changes from ValueNotifier
    widget.landmarkNotifier.addListener(_onNewLandmarks);

    // Start Step 1 timeout (15 seconds per step)
    _startCaptureTimeout();
  }

  void _startCaptureTimeout() {
    _captureElapsedSeconds = 0;
    _captureTimeoutTimer?.cancel();
    _captureTimeoutTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) { timer.cancel(); return; }
      setState(() => _captureElapsedSeconds++);
      
      // Auto-fail after 15 seconds of no progress
      if (_captureElapsedSeconds >= 15) {
        timer.cancel();
        _showError('Timeout: Could not detect stable gesture. Please try again.');
      }
    });
  }

  void _onNewLandmarks() {
    final landmarks = widget.landmarkNotifier.value;
    if (!mounted || landmarks == null || landmarks.length != 21) return;

    setState(() => _currentLandmarks = landmarks);

    // Calculate curl ratio
    _currentRatio = GestureFSM.calculateInnerPalmRatio(landmarks);
    
    // Extract biometric vector from this frame
    final vector = widget.biometrics.extractVector(landmarks);
    if (vector == null) return;

    // Determine gesture type
    final isOpenPalm = _currentRatio > GestureFSM.tOpenRatio;
    final isPartialClose = _currentRatio >= GestureFSM.tGrabMinRatio && 
                           _currentRatio <= GestureFSM.tGrabMaxRatio;
    final isFist = _currentRatio < GestureFSM.tFistMaxRatio;

    // ─────────────────────────────────────────────────────────────────────────
    // STATE MACHINE: Handle each registration step
    // ─────────────────────────────────────────────────────────────────────────
    
    switch (_step) {
      case _RegistrationStep.step1OpenPalm:
        // Waiting for user to click [Capture Step 1]
        if (isOpenPalm) {
          _setFeedback('✅ Open hand detected. Click "Capture Step 1 ✋🏻" to begin.',
              Colors.greenAccent);
        } else if (isFist) {
          _setFeedback('❌ Closed fist detected. Please open your hand.', Colors.orangeAccent);
        } else {
          _setFeedback('Align your open hand with fingers spread.', Colors.white70);
        }
        return;

      case _RegistrationStep.step1Capturing:
        // Actively collecting frames for Step 1
        if (!isOpenPalm) {
          _setFeedback('❌ Hand closed. Please keep hand open.', Colors.redAccent);
          _step1FramesCollected = 0;
          return;
        }

        // Feed into liveness + enrollment
        widget.biometrics.verifyLiveness(vector);
        final enrollStatus = widget.biometrics.collectEnrollmentFrame(vector);

        _step1FramesCollected = enrollStatus['framesCollected'] ?? 0;
        _setFeedback(
          'Step 1 Capture: $_step1FramesCollected / 5 frames stable...',
          Colors.lightBlueAccent,
        );

        // Check if Step 1 is complete
        if (enrollStatus['ready'] == true) {
          _step1Vector = widget.biometrics.getFinalEnrollmentVector();
          _completeStep1();
        }
        return;

      case _RegistrationStep.step2ClosedFist:
        // Waiting for user to click [Capture Step 2 & Save]
        if (isFist) {
          _setFeedback('✅ Closed fist detected. Click "Capture Step 2 & Save ✊🏻" to finalize.',
              Colors.greenAccent);
        } else if (isOpenPalm) {
          _setFeedback('❌ Open hand detected. Please close your hand into a fist.', Colors.orangeAccent);
        } else {
          _setFeedback('Align your closed fist with knuckles forward.', Colors.white70);
        }
        return;

      case _RegistrationStep.step2Capturing:
        // Actively collecting frames for Step 2
        if (!isFist) {
          _setFeedback('❌ Hand opened. Please keep hand closed.', Colors.redAccent);
          _step2FramesCollected = 0;
          return;
        }

        // Feed into liveness + enrollment (reset for Step 2)
        widget.biometrics.verifyLiveness(vector);
        final enrollStatus2 = widget.biometrics.collectEnrollmentFrame(vector);

        _step2FramesCollected = enrollStatus2['framesCollected'] ?? 0;
        _setFeedback(
          'Step 2 Capture: $_step2FramesCollected / 5 frames stable...',
          Colors.lightBlueAccent,
        );

        // Check if Step 2 is complete
        if (enrollStatus2['ready'] == true) {
          _step2Vector = widget.biometrics.getFinalEnrollmentVector();
          _completeStep2();
        }
        return;

      case _RegistrationStep.complete:
        // Registration complete, ignore incoming frames
        return;
    }
  }

  void _setFeedback(String message, Color color) {
    if (mounted) {
      setState(() {
        _detectionFeedback = message;
      });
    }
  }

  /// User clicked [Capture Step 1 ✋🏻] button
  void onCaptureStep1Clicked() {
    if (_step != _RegistrationStep.step1OpenPalm) return;
    
    if (_currentRatio <= GestureFSM.tOpenRatio) {
      _showError('Please open your hand before capturing.');
      return;
    }

    // Reset biometric session and start fresh collection for Step 1
    widget.biometrics.resetBiometricSession();
    
    setState(() {
      _step = _RegistrationStep.step1Capturing;
      _step1FramesCollected = 0;
      _captureElapsedSeconds = 0;
    });

    _setFeedback('Holding hand steady. Collecting stable frames...', Colors.lightBlueAccent);
    _startCaptureTimeout();
  }

  /// Step 1 collection complete
  void _completeStep1() {
    _captureTimeoutTimer?.cancel();
    
    if (_step1Vector == null) {
      _showError('Failed to calibrate Step 1. Please try again.');
      return;
    }

    setState(() {
      _step = _RegistrationStep.step2ClosedFist;
      _captureElapsedSeconds = 0;
    });

    _setFeedback('✅ Step 1 Complete! Now prepare to capture Step 2...', Colors.greenAccent);
    _startCaptureTimeout();
  }

  /// User clicked [Capture Step 2 & Save ✊🏻] button
  void onCaptureStep2Clicked() {
    if (_step != _RegistrationStep.step2ClosedFist) return;

    if (_currentRatio >= GestureFSM.tFistMaxRatio) {
      _showError('Please close your hand into a fist before capturing.');
      return;
    }

    // Reset collection for Step 2
    widget.biometrics.resetBiometricSession();

    setState(() {
      _step = _RegistrationStep.step2Capturing;
      _step2FramesCollected = 0;
      _captureElapsedSeconds = 0;
    });

    _setFeedback('Holding fist steady. Collecting stable frames...', Colors.lightBlueAccent);
    _startCaptureTimeout();
  }

  /// Step 2 collection complete → finalize and return to caller
  void _completeStep2() {
    _captureTimeoutTimer?.cancel();

    if (_step2Vector == null) {
      _showError('Failed to calibrate Step 2. Please try again.');
      return;
    }

    setState(() => _step = _RegistrationStep.complete);

    _setFeedback('✅ Hand Biometrics Registered to Cloud MySQL!', Colors.greenAccent);

    // Call success callback with final vector
    Future.delayed(const Duration(milliseconds: 500), () {
      if (mounted) {
        widget.onRegistrationComplete(_step2Vector!);
      }
    });
  }

  void _showError(String message) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(message),
        backgroundColor: Colors.red,
        duration: const Duration(seconds: 3),
      ),
    );
  }

  void _handleCancel() {
    _captureTimeoutTimer?.cancel();
    widget.onCancel();
  }

  @override
  void dispose() {
    _pulseAnim.dispose();
    widget.landmarkNotifier.removeListener(_onNewLandmarks);
    _captureTimeoutTimer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.of(context).size;
    final isStepCapturing = _step == _RegistrationStep.step1Capturing ||
                            _step == _RegistrationStep.step2Capturing;
    final isComplete = _step == _RegistrationStep.complete;

    return Dialog(
      backgroundColor: Colors.transparent,
      insetPadding: const EdgeInsets.all(16),
      child: Container(
        width: min(600, size.width - 32),
        decoration: BoxDecoration(
          color: const Color(0xFF0F172A),
          borderRadius: BorderRadius.circular(20),
          border: Border.all(
            color: widget.theme.accentBlue.withValues(alpha: 0.4),
            width: 2,
          ),
          boxShadow: [
            BoxShadow(
              color: widget.theme.accentBlue.withValues(alpha: 0.15),
              blurRadius: 24,
              spreadRadius: 4,
            ),
          ],
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            // ── Header ──────────────────────────────────────────────────────
            Padding(
              padding: const EdgeInsets.all(20),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    'Hand Registration Wizard',
                    style: GoogleFonts.jetBrainsMono(
                      color: Colors.white,
                      fontSize: 18,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    _getStepTitle(),
                    style: GoogleFonts.jetBrainsMono(
                      color: widget.theme.accentBlue,
                      fontSize: 14,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                ],
              ),
            ),

            // ── Landmark preview (3D visualization) ──────────────────────────
            Container(
              height: 300,
              width: double.infinity,
              color: const Color(0xFF1A2332).withValues(alpha: 0.8),
              child: Stack(
                alignment: Alignment.center,
                children: [
                  // Custom painter for hand landmarks
                  if (_currentLandmarks != null)
                    CustomPaint(
                      painter: HandLandmarkPainter(
                        landmarks: _currentLandmarks!,
                        isFrontCamera: true,
                        isHandDetected: true,
                      ),
                      size: Size.infinite,
                    ),
                  
                  // Center alignment box (pulsing)
                  if (isStepCapturing)
                    _buildAlignmentBox(),

                  // Step indicator overlay
                  Positioned(
                    top: 12,
                    right: 12,
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 6,
                      ),
                      decoration: BoxDecoration(
                        color: _getStepColor().withValues(alpha: 0.2),
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(
                          color: _getStepColor(),
                          width: 1.5,
                        ),
                      ),
                      child: Text(
                        _getStepNumber(),
                        style: GoogleFonts.jetBrainsMono(
                          color: _getStepColor(),
                          fontSize: 12,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),

            // ── Progress & Metrics ──────────────────────────────────────────
            Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  // Curl ratio gauge
                  _buildRatioGauge(),
                  const SizedBox(height: 12),
                  
                  // Detection feedback
                  Text(
                    _detectionFeedback.isNotEmpty
                        ? _detectionFeedback
                        : 'Initializing...',
                    textAlign: TextAlign.center,
                    style: GoogleFonts.jetBrainsMono(
                      color: Colors.white70,
                      fontSize: 12,
                      height: 1.5,
                    ),
                  ),

                  if (isStepCapturing) ...[
                    const SizedBox(height: 12),
                    LinearProgressIndicator(
                      value: _step == _RegistrationStep.step1Capturing
                          ? _step1FramesCollected / 5.0
                          : _step2FramesCollected / 5.0,
                      backgroundColor: Colors.white10,
                      valueColor: AlwaysStoppedAnimation<Color>(
                        widget.theme.accentBlue,
                      ),
                      minHeight: 6,
                    ),
                  ],
                ],
              ),
            ),

            // ── Action Buttons ──────────────────────────────────────────────
            Padding(
              padding: const EdgeInsets.all(16),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                children: [
                  // Cancel button
                  ElevatedButton.icon(
                    onPressed: _handleCancel,
                    icon: const Icon(Icons.close),
                    label: const Text('Cancel'),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: Colors.red.withValues(alpha: 0.2),
                      foregroundColor: Colors.redAccent,
                      side: BorderSide(
                        color: Colors.redAccent.withValues(alpha: 0.5),
                      ),
                    ),
                  ),

                  // Step-specific action button
                  if (_step == _RegistrationStep.step1OpenPalm)
                    ElevatedButton.icon(
                      onPressed: onCaptureStep1Clicked,
                      icon: const Icon(Icons.pan_tool),
                      label: const Text('Capture Step 1 ✋🏻'),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: widget.theme.accentBlue.withValues(alpha: 0.3),
                        foregroundColor: widget.theme.accentBlue,
                        side: BorderSide(
                          color: widget.theme.accentBlue.withValues(alpha: 0.7),
                        ),
                      ),
                    )
                  else if (_step == _RegistrationStep.step2ClosedFist)
                    ElevatedButton.icon(
                      onPressed: onCaptureStep2Clicked,
                      icon: const Icon(Icons.sports_kabaddi),
                      label: const Text('Capture Step 2 ✊🏻'),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: widget.theme.accentBlue.withValues(alpha: 0.3),
                        foregroundColor: widget.theme.accentBlue,
                        side: BorderSide(
                          color: widget.theme.accentBlue.withValues(alpha: 0.7),
                        ),
                      ),
                    )
                  else if (isComplete)
                    ElevatedButton.icon(
                      onPressed: _handleCancel,
                      icon: const Icon(Icons.check_circle),
                      label: const Text('Done'),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: Colors.green.withValues(alpha: 0.2),
                        foregroundColor: Colors.greenAccent,
                        side: BorderSide(
                          color: Colors.greenAccent.withValues(alpha: 0.7),
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  /// Build pulsing alignment box for capture guidance
  Widget _buildAlignmentBox() {
    return ScaleTransition(
      scale: Tween<double>(begin: 0.95, end: 1.05)
          .animate(CurvedAnimation(parent: _pulseAnim, curve: Curves.easeInOut)),
      child: Container(
        width: 180,
        height: 180,
        decoration: BoxDecoration(
          border: Border.all(
            color: _getStepColor().withValues(alpha: 0.6),
            width: 2,
          ),
          borderRadius: BorderRadius.circular(12),
        ),
        child: Center(
          child: Text(
            _step == _RegistrationStep.step1Capturing ? '✋' : '✊',
            style: const TextStyle(fontSize: 64),
          ),
        ),
      ),
    );
  }

  /// Build curl ratio gauge (visual feedback)
  Widget _buildRatioGauge() {
    final normalized = (_currentRatio.clamp(0.8, 2.0) - 0.8) / 1.2;
    
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(
              'Curl Ratio: ${_currentRatio.toStringAsFixed(2)}',
              style: GoogleFonts.jetBrainsMono(
                color: Colors.white70,
                fontSize: 11,
              ),
            ),
            Text(
              '(Open: >1.35  Grab: 1.15-1.30  Fist: <1.15)',
              style: GoogleFonts.jetBrainsMono(
                color: Colors.white38,
                fontSize: 10,
              ),
            ),
          ],
        ),
        const SizedBox(height: 8),
        ClipRRect(
          borderRadius: BorderRadius.circular(4),
          child: LinearProgressIndicator(
            value: normalized,
            backgroundColor: Colors.white10,
            valueColor: AlwaysStoppedAnimation<Color>(
              _getStepColor(),
            ),
            minHeight: 8,
          ),
        ),
      ],
    );
  }

  String _getStepTitle() {
    switch (_step) {
      case _RegistrationStep.step1OpenPalm:
        return 'Step 1: Align Open Hand ✋🏻';
      case _RegistrationStep.step1Capturing:
        return 'Step 1: Capturing Open Hand...';
      case _RegistrationStep.step2ClosedFist:
        return 'Step 2: Align Closed Fist ✊🏻';
      case _RegistrationStep.step2Capturing:
        return 'Step 2: Capturing Closed Fist...';
      case _RegistrationStep.complete:
        return 'Registration Complete! ✅';
    }
  }

  String _getStepNumber() {
    switch (_step) {
      case _RegistrationStep.step1OpenPalm:
      case _RegistrationStep.step1Capturing:
        return 'Step 1 of 2';
      case _RegistrationStep.step2ClosedFist:
      case _RegistrationStep.step2Capturing:
        return 'Step 2 of 2';
      case _RegistrationStep.complete:
        return 'Complete';
    }
  }

  Color _getStepColor() {
    switch (_step) {
      case _RegistrationStep.step1OpenPalm:
      case _RegistrationStep.step1Capturing:
        return Colors.lightBlueAccent;
      case _RegistrationStep.step2ClosedFist:
      case _RegistrationStep.step2Capturing:
        return Colors.purpleAccent;
      case _RegistrationStep.complete:
        return Colors.greenAccent;
    }
  }
}
