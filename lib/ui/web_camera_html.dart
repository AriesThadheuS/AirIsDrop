// ignore_for_file: avoid_web_libraries_in_flutter, deprecated_member_use
import 'dart:html' as html;
import 'dart:ui_web' as ui_web;
import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

class WebNativeCameraView extends StatefulWidget {
  final VoidCallback? onStreamReady;
  final bool isFrontCamera;

  const WebNativeCameraView({
    super.key,
    this.onStreamReady,
    this.isFrontCamera = true,
  });

  @override
  State<WebNativeCameraView> createState() => _WebNativeCameraViewState();
}

class _WebNativeCameraViewState extends State<WebNativeCameraView> {
  late String _viewTypeId;
  html.VideoElement? _videoElement;
  html.MediaStream? _mediaStream;
  String? _errorMessage;
  bool _isLoading = true;

  @override
  void initState() {
    super.initState();
    _viewTypeId = 'web-camera-view-${DateTime.now().millisecondsSinceEpoch}';
    _setupVideoElement();
  }

  @override
  void didUpdateWidget(covariant WebNativeCameraView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.isFrontCamera != widget.isFrontCamera) {
      _restartCameraStream();
    }
  }

  void _setupVideoElement() {
    try {
      _videoElement = html.VideoElement()
        ..id = 'web-camera-video'
        ..autoplay = true
        ..muted = true
        ..style.width = '100%'
        ..style.height = '100%'
        ..style.objectFit = 'cover'
        ..style.display = 'block'
        ..style.margin = '0 auto';

      if (widget.isFrontCamera) {
        _videoElement!.style.transform = 'scaleX(-1)';
      } else {
        _videoElement!.style.transform = 'none';
      }

      ui_web.platformViewRegistry.registerViewFactory(
        _viewTypeId,
        (int viewId) => _videoElement!,
      );

      _startCameraStream();
    } catch (e) {
      if (mounted) {
        setState(() {
          _errorMessage = 'Web Video Element Registration Error: $e';
          _isLoading = false;
        });
      }
    }
  }

  void _startCameraStream() async {
    if (!mounted) return;
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    if (html.window.navigator.mediaDevices == null) {
      if (mounted) {
        setState(() {
          _errorMessage =
              'Camera API not supported or non-HTTPS connection. Please use a secure browser (HTTPS).';
          _isLoading = false;
        });
      }
      return;
    }

    try {
      final facingMode = widget.isFrontCamera ? 'user' : 'environment';
      final constraints = {
        'video': {'facingMode': facingMode, 'width': 1280, 'height': 720},
        'audio': false,
      };
      final stream = await html.window.navigator.mediaDevices!.getUserMedia(constraints);
      _mediaStream = stream;
      if (_videoElement != null) {
        _videoElement!.srcObject = stream;
        await _videoElement!.play();
        if (mounted) {
          setState(() {
            _isLoading = false;
            _errorMessage = null;
          });
        }
        widget.onStreamReady?.call();
      }
    } catch (e) {
      debugPrint('[WebNativeCameraView] Error accessing camera: $e');
      if (mounted) {
        setState(() {
          _isLoading = false;
          _errorMessage =
              'Camera Access Required. Please allow browser camera permissions and retry.';
        });
      }
    }
  }

  void _restartCameraStream() {
    _stopCameraStream();
    _startCameraStream();
  }

  void _stopCameraStream() {
    try {
      if (_mediaStream != null) {
        for (var track in _mediaStream!.getTracks()) {
          track.stop();
        }
        _mediaStream = null;
      }
    } catch (_) {}
  }

  @override
  void dispose() {
    _stopCameraStream();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (_errorMessage != null) {
      return Container(
        color: const Color(0xFF0B0E14),
        padding: const EdgeInsets.all(24),
        child: Center(
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              const Icon(Icons.videocam_off_rounded, color: Colors.orangeAccent, size: 48),
              const SizedBox(height: 16),
              Text(
                'Camera Access Required',
                style: GoogleFonts.orbitron(
                  color: Colors.white,
                  fontWeight: FontWeight.bold,
                  fontSize: 16,
                ),
              ),
              const SizedBox(height: 8),
              Text(
                _errorMessage!,
                textAlign: TextAlign.center,
                style: GoogleFonts.inter(color: Colors.white70, fontSize: 12),
              ),
              const SizedBox(height: 20),
              ElevatedButton.icon(
                style: ElevatedButton.styleFrom(
                  backgroundColor: const Color(0xFF00F0FF),
                  foregroundColor: Colors.black,
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                  padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
                ),
                onPressed: _startCameraStream,
                icon: const Icon(Icons.refresh_rounded, size: 18),
                label: Text(
                  'GRANT / RETRY CAMERA ACCESS',
                  style: GoogleFonts.orbitron(fontWeight: FontWeight.bold, fontSize: 11),
                ),
              ),
            ],
          ),
        ),
      );
    }

    if (_isLoading) {
      return Container(
        color: const Color(0xFF0B0E14),
        child: const Center(
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              SizedBox(
                width: 28,
                height: 28,
                child: CircularProgressIndicator(strokeWidth: 2.5, color: Color(0xFF00F0FF)),
              ),
              SizedBox(height: 12),
              Text(
                'Requesting camera permission...',
                style: TextStyle(color: Colors.white54, fontSize: 12),
              ),
            ],
          ),
        ),
      );
    }

    return HtmlElementView(viewType: _viewTypeId);
  }
}
