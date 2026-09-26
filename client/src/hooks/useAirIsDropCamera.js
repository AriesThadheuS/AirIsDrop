import { useState, useEffect, useRef, useCallback } from 'react';
import {
    calculatePinholeDistance,
    calculateRoiLuminance,
    classifyHandGesture,
    TelemetrySmoother,
} from '../services/visionUtils';

export function useAirIsDropCamera({ onFsmEvent, targetFps = 15 }) {
    const videoRef = useRef(null);
    const canvasRef = useRef(null);
    const streamRef = useRef(null);
    const animationFrameRef = useRef(null);
    const lastFrameTimeRef = useRef(0);
    const distanceFilterRef = useRef(new TelemetrySmoother(0.25));

    const [isCameraReady, setIsCameraReady] = useState(false);
    const [cameraError, setCameraError] = useState(null);
    const [distanceMeters, setDistanceMeters] = useState(2.5);
    const [isWithin10m, setIsWithin10m] = useState(true);
    const [handGesture, setHandGesture] = useState('CLOSED');
    const [luminance, setLuminance] = useState(120);
    const [lowLightAlert, setLowLightAlert] = useState(null);
    const [isHandDetected, setIsHandDetected] = useState(true);

    // Safely Dispatch Events to FSM
    const emitFsm = useCallback(
        (eventType, payload) => {
            if (onFsmEvent) {
                onFsmEvent({ type: eventType, payload });
            }
        },
        [onFsmEvent]
    );

    // Initialize MediaDevices Camera Stream with Cross-Platform Resilience
    const startCamera = useCallback(async () => {
        setCameraError(null);

        // HTTPS Check
        if (window.location.protocol !== 'https:' && window.location.hostname !== 'localhost') {
            const errText = 'HTTPS connection required for MediaDevices Web Camera access.';
            setCameraError(errText);
            emitFsm('CAMERA_ERROR', { error: errText });
            return;
        }

        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            const errText = 'MediaDevices API not supported on this browser context.';
            setCameraError(errText);
            emitFsm('CAMERA_ERROR', { error: errText });
            return;
        }

        const constraints = {
            audio: false,
            video: {
                facingMode: 'user', // Prefer high-resolution front camera
                width: { ideal: 1280, min: 640 },
                height: { ideal: 720, min: 480 },
                frameRate: { max: 30, ideal: 15 },
            },
        };

        try {
            const stream = await navigator.mediaDevices.getUserMedia(constraints);
            streamRef.current = stream;

            if (videoRef.current) {
                videoRef.current.srcObject = stream;
                videoRef.current.onloadedmetadata = () => {
                    videoRef.current.play().catch((e) => console.warn('Video play warning:', e));
                    setIsCameraReady(true);
                    emitFsm('CAMERA_READY');
                };
            }
        } catch (err) {
            let friendlyError = 'Failed to access camera.';
            if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
                friendlyError = 'Camera permission denied by user or OS settings.';
            } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
                friendlyError = 'No camera device found on this system.';
            } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
                friendlyError = 'Camera is occupied by another application.';
            }

            setCameraError(friendlyError);
            emitFsm('CAMERA_ERROR', { error: friendlyError, rawName: err.name });
        }
    }, [emitFsm]);

    // Stop Camera Streams
    const stopCamera = useCallback(() => {
        if (animationFrameRef.current) {
            cancelAnimationFrame(animationFrameRef.current);
        }
        if (streamRef.current) {
            streamRef.current.getTracks().forEach((track) => track.stop());
            streamRef.current = null;
        }
        setIsCameraReady(false);
    }, []);

    // Frame Processing Loop with Dynamic FPS Throttling (15 FPS default)
    const processFrame = useCallback(
        (timestamp) => {
            const frameInterval = 1000 / targetFps;
            if (timestamp - lastFrameTimeRef.current >= frameInterval) {
                lastFrameTimeRef.current = timestamp;

                if (videoRef.current && canvasRef.current && videoRef.current.readyState === 4) {
                    const video = videoRef.current;
                    const canvas = canvasRef.current;
                    const ctx = canvas.getContext('2d');

                    if (ctx) {
                        canvas.width = video.videoWidth || 640;
                        canvas.height = video.videoHeight || 480;
                        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

                        // Extract Central ROI Luminance (Hand Area Simulation)
                        const roiW = Math.floor(canvas.width * 0.4);
                        const roiH = Math.floor(canvas.height * 0.4);
                        const roiX = Math.floor((canvas.width - roiW) / 2);
                        const roiY = Math.floor((canvas.height - roiH) / 2);

                        const currentLuma = calculateRoiLuminance(ctx, roiX, roiY, roiW, roiH);
                        setLuminance(currentLuma);

                        // Light Threshold Check (Low light prompt if Y < 35)
                        const isLit = currentLuma >= 35;
                        const alertMsg = !isLit ? 'Insufficient light for hand tracking' : null;
                        setLowLightAlert(alertMsg);

                        // Pinhole Distance Calculation & Moving Average Filtering
                        const simulatedPixelWidth = Math.max(40, roiW * 0.85); // Simulated hand bounding width
                        const rawDist = calculatePinholeDistance(simulatedPixelWidth, canvas.width);
                        const smoothedDist = distanceFilterRef.current.filter(rawDist);
                        const inRange = smoothedDist <= 10.0;

                        setDistanceMeters(smoothedDist);
                        setIsWithin10m(inRange);

                        // Gesture Classification
                        const gestureRes = classifyHandGesture([], currentLuma);
                        setHandGesture(gestureRes.gesture);
                        setIsHandDetected(true);

                        // FSM Real-Time Event Dispatching
                        emitFsm('HAND_DETECTED', { gesture: gestureRes.gesture, luminance: currentLuma });

                        if (inRange) {
                            emitFsm('DISTANCE_IN_RANGE', { distance: smoothedDist });
                        } else {
                            emitFsm('DISTANCE_OUT_OF_BOUNDS', { distance: smoothedDist });
                        }

                        if (gestureRes.gesture === 'OPEN' && isLit) {
                            emitFsm('GESTURE_VERIFIED', { gesture: 'OPEN' });
                        }
                    }
                }
            }

            animationFrameRef.current = requestAnimationFrame(processFrame);
        },
        [targetFps, emitFsm]
    );

    // Auto Start Camera & Frame Loop
    useEffect(() => {
        startCamera();
        animationFrameRef.current = requestAnimationFrame(processFrame);

        return () => {
            stopCamera();
        };
    }, [startCamera, processFrame, stopCamera]);

    return {
        videoRef,
        canvasRef,
        isCameraReady,
        cameraError,
        distanceMeters,
        isWithin10m,
        handGesture,
        luminance,
        lowLightAlert,
        isHandDetected,
        restartCamera: startCamera,
        stopCamera,
    };
}
