// ─────────────────────────────────────────────────────────────────────────────
// Web Camera Permissions Manager
// Browser-based camera + microphone access for hand biometric recognition
// and ultrasonic peer discovery at 0-10m range
//
// Supports: Chrome, Firefox, Safari, Edge (modern browsers with getUserMedia API)
// ─────────────────────────────────────────────────────────────────────────────

'use strict';

// Global camera/audio stream state
window.AirIsDropCameraManager = {
  videoStream: null,
  audioStream: null,
  audioContext: null,
  analyser: null,
  isPermissionGranted: false,

  // ─────────────────────────────────────────────────────────────────────────
  // Request camera permissions (video: 1280x720, front-facing)
  // ─────────────────────────────────────────────────────────────────────────
  requestCameraAccess: async function(videoElementId = 'video_preview') {
    console.log('[CameraManager] Requesting camera access...');
    
    try {
      const constraints = {
        video: {
          facingMode: 'user',  // Front camera for hand gestures
          width: { ideal: 1280 },
          height: { ideal: 720 },
          aspectRatio: { ideal: 16 / 9 },
        },
        audio: false,  // Audio handled separately for ultrasonic
      };

      this.videoStream = await navigator.mediaDevices.getUserMedia(constraints);
      
      const videoElement = document.getElementById(videoElementId);
      if (videoElement) {
        videoElement.srcObject = this.videoStream;
        videoElement.onloadedmetadata = () => {
          videoElement.play();
          console.log('[CameraManager] Camera stream started, video playing');
        };
      }

      this.isPermissionGranted = true;
      console.log('[CameraManager] ✓ Camera access granted');
      return { success: true, message: 'Camera access granted' };

    } catch (err) {
      console.error('[CameraManager] Camera access denied or unavailable:', err.message);
      
      if (err.name === 'NotAllowedError') {
        return { success: false, message: 'Camera permission denied by user' };
      } else if (err.name === 'NotFoundError') {
        return { success: false, message: 'No camera device found' };
      } else {
        return { success: false, message: `Camera error: ${err.message}` };
      }
    }
  },

  // ─────────────────────────────────────────────────────────────────────────
  // Request microphone permissions (audio: for 18-21kHz ultrasonic listening)
  // ─────────────────────────────────────────────────────────────────────────
  requestMicrophoneAccess: async function() {
    console.log('[CameraManager] Requesting microphone access...');
    
    try {
      const constraints = {
        audio: {
          echoCancellation: false,      // Preserve ultrasonic peaks
          noiseSuppression: false,      // Don't filter high frequencies
          autoGainControl: false,       // Manual gain for FFT analysis
          sampleRate: 48000,            // High sample rate for 18-21kHz
        },
        video: false,
      };

      this.audioStream = await navigator.mediaDevices.getUserMedia(constraints);
      
      // Create AudioContext for ultrasonic analysis
      if (!this.audioContext) {
        this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
      }

      const source = this.audioContext.createMediaStreamSource(this.audioStream);
      
      // Create analyser for FFT (Goertzel-like frequency detection)
      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 4096;  // High resolution for ultrasonic frequencies
      this.analyser.minDecibels = -90;
      this.analyser.maxDecibels = 0;

      source.connect(this.analyser);

      console.log('[CameraManager] ✓ Microphone access granted (sample rate: ' +
        this.audioContext.sampleRate + 'Hz, FFT size: ' + this.analyser.fftSize + ')');
      
      return { 
        success: true, 
        message: 'Microphone access granted',
        sampleRate: this.audioContext.sampleRate,
        fftSize: this.analyser.fftSize,
      };

    } catch (err) {
      console.error('[CameraManager] Microphone access denied or unavailable:', err.message);
      
      if (err.name === 'NotAllowedError') {
        return { success: false, message: 'Microphone permission denied by user' };
      } else if (err.name === 'NotFoundError') {
        return { success: false, message: 'No microphone device found' };
      } else {
        return { success: false, message: `Microphone error: ${err.message}` };
      }
    }
  },

  // ─────────────────────────────────────────────────────────────────────────
  // Request both camera + microphone simultaneously
  // ─────────────────────────────────────────────────────────────────────────
  requestAllPermissions: async function(videoElementId = 'video_preview') {
    console.log('[CameraManager] Requesting all permissions (camera + mic)...');
    
    const cameraResult = await this.requestCameraAccess(videoElementId);
    const micResult = await this.requestMicrophoneAccess();

    const allGranted = cameraResult.success && micResult.success;
    
    return {
      camera: cameraResult,
      microphone: micResult,
      allGranted: allGranted,
    };
  },

  // ─────────────────────────────────────────────────────────────────────────
  // Get frequency data from microphone (for ultrasonic detection)
  // Returns Uint8Array of FFT bins
  // ─────────────────────────────────────────────────────────────────────────
  getFrequencyData: function() {
    if (!this.analyser) {
      console.warn('[CameraManager] Analyser not initialized');
      return null;
    }

    const dataArray = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteFrequencyData(dataArray);
    return dataArray;
  },

  // ─────────────────────────────────────────────────────────────────────────
  // Get waveform data from microphone
  // Returns Uint8Array of time-domain samples
  // ─────────────────────────────────────────────────────────────────────────
  getTimeDomainData: function() {
    if (!this.analyser) {
      console.warn('[CameraManager] Analyser not initialized');
      return null;
    }

    const dataArray = new Uint8Array(this.analyser.fftSize);
    this.analyser.getByteTimeDomainData(dataArray);
    return dataArray;
  },

  // ─────────────────────────────────────────────────────────────────────────
  // Stop camera stream
  // ─────────────────────────────────────────────────────────────────────────
  stopCamera: function() {
    if (this.videoStream) {
      this.videoStream.getTracks().forEach(track => track.stop());
      this.videoStream = null;
      console.log('[CameraManager] Camera stream stopped');
    }
  },

  // ─────────────────────────────────────────────────────────────────────────
  // Stop microphone stream
  // ─────────────────────────────────────────────────────────────────────────
  stopMicrophone: function() {
    if (this.audioStream) {
      this.audioStream.getTracks().forEach(track => track.stop());
      this.audioStream = null;
      console.log('[CameraManager] Microphone stream stopped');
    }
  },

  // ─────────────────────────────────────────────────────────────────────────
  // Stop all streams (cleanup)
  // ─────────────────────────────────────────────────────────────────────────
  stopAll: function() {
    this.stopCamera();
    this.stopMicrophone();
    if (this.audioContext) {
      this.audioContext.close();
      this.audioContext = null;
    }
    this.isPermissionGranted = false;
    console.log('[CameraManager] All streams stopped');
  },

  // ─────────────────────────────────────────────────────────────────────────
  // Check if permissions already granted (browser-side detection)
  // ─────────────────────────────────────────────────────────────────────────
  checkPermissionStatus: async function() {
    console.log('[CameraManager] Checking permission status...');
    
    try {
      const cameraStatus = await navigator.permissions.query({ name: 'camera' });
      const micStatus = await navigator.permissions.query({ name: 'microphone' });

      console.log('[CameraManager] Camera:', cameraStatus.state);
      console.log('[CameraManager] Microphone:', micStatus.state);

      // Listen for permission changes
      cameraStatus.addEventListener('change', () => {
        console.log('[CameraManager] Camera permission changed:', cameraStatus.state);
      });

      micStatus.addEventListener('change', () => {
        console.log('[CameraManager] Microphone permission changed:', micStatus.state);
      });

      return {
        camera: cameraStatus.state,
        microphone: micStatus.state,
      };
    } catch (err) {
      console.warn('[CameraManager] Permission API not supported:', err.message);
      return null;
    }
  },

  // ─────────────────────────────────────────────────────────────────────────
  // Get video track settings (for debugging / verification)
  // ─────────────────────────────────────────────────────────────────────────
  getVideoSettings: function() {
    if (!this.videoStream) {
      return null;
    }

    const videoTrack = this.videoStream.getVideoTracks()[0];
    if (!videoTrack) {
      return null;
    }

    return {
      settings: videoTrack.getSettings(),
      constraints: videoTrack.getConstraints(),
      capabilities: videoTrack.getCapabilities ? videoTrack.getCapabilities() : null,
    };
  },

  // ─────────────────────────────────────────────────────────────────────────
  // Get audio track settings
  // ─────────────────────────────────────────────────────────────────────────
  getAudioSettings: function() {
    if (!this.audioStream) {
      return null;
    }

    const audioTrack = this.audioStream.getAudioTracks()[0];
    if (!audioTrack) {
      return null;
    }

    return {
      settings: audioTrack.getSettings(),
      constraints: audioTrack.getConstraints(),
      capabilities: audioTrack.getCapabilities ? audioTrack.getCapabilities() : null,
    };
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Initialize: Expose to Flutter via window object
// ─────────────────────────────────────────────────────────────────────────────
console.log('[CameraManager] ✓ Web camera permissions manager loaded');
console.log('[CameraManager] Available methods:');
console.log('  • requestCameraAccess(videoElementId)');
console.log('  • requestMicrophoneAccess()');
console.log('  • requestAllPermissions(videoElementId)');
console.log('  • getFrequencyData() -> Uint8Array (FFT)');
console.log('  • getTimeDomainData() -> Uint8Array (waveform)');
console.log('  • stopCamera()');
console.log('  • stopMicrophone()');
console.log('  • stopAll()');
console.log('  • checkPermissionStatus()');
console.log('  • getVideoSettings()');
console.log('  • getAudioSettings()');
