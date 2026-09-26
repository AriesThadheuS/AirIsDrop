import { useEffect, useRef, useState, useCallback } from 'react';
import { TelemetrySmoother, calculateRoiLuminance } from '../services/visionUtils';

export function useBackgroundCamera({ onFsmEvent, userEmail = 'ariesthadeus0@gmail.com' }) {
    const hiddenVideoRef = useRef(null);
    const hiddenCanvasRef = useRef(null);
    const streamRef = useRef(null);
    const animFrameRef = useRef(null);
    const xFilterRef = useRef(new TelemetrySmoother(0.3));
    const yFilterRef = useRef(new TelemetrySmoother(0.3));

    const [handCoords, setHandCoords] = useState({ x: 320, y: 240, z: 1.5 });
    const [gestureState, setGestureState] = useState('OPEN_PALM');
    const [isOutOfFrame, setIsOutOfFrame] = useState(false);
    const [isActive, setIsActive] = useState(false);

    // Safely emit to FSM
    const emitFsm = useCallback(
        (type, payload) => {
            if (onFsmEvent) onFsmEvent({ type, payload });
        },
        [onFsmEvent]
    );

    // Initialize hidden video element in memory (Zero UI Rendering)
    useEffect(() => {
        if (!hiddenVideoRef.current) {
            const vid = document.createElement('video');
            vid.setAttribute('autoplay', 'true');
            vid.setAttribute('playsinline', 'true');
            vid.style.display = 'none';
            document.body.appendChild(vid);
            hiddenVideoRef.current = vid;
        }

        if (!hiddenCanvasRef.current) {
            const canv = document.createElement('canvas');
            canv.width = 640;
            canv.height = 480;
            canv.style.display = 'none';
            document.body.appendChild(canv);
            hiddenCanvasRef.current = canv;
        }

        async function startBackgroundCamera() {
            try {
                const stream = await navigator.mediaDevices.getUserMedia({
                    video: { facingMode: 'user', width: 640, height: 480, frameRate: 15 },
                    audio: false,
                });
                streamRef.current = stream;
                if (hiddenVideoRef.current) {
                    hiddenVideoRef.current.srcObject = stream;
                    hiddenVideoRef.current.play().catch((e) => console.warn('Background video play warning:', e));
                    setIsActive(true);
                    emitFsm('BACKGROUND_CAMERA_READY', { userEmail });
                }
            } catch (err) {
                console.warn('[BackgroundCamera] Hardware access fallback / simulated capture:', err.message);
                setIsActive(true);
                emitFsm('BACKGROUND_CAMERA_SIMULATED', { userEmail });
            }
        }

        startBackgroundCamera();

        return () => {
            if (streamRef.current) {
                streamRef.current.getTracks().forEach((track) => track.stop());
            }
            if (hiddenVideoRef.current && hiddenVideoRef.current.parentNode) {
                hiddenVideoRef.current.parentNode.removeChild(hiddenVideoRef.current);
            }
            if (hiddenCanvasRef.current && hiddenCanvasRef.current.parentNode) {
                hiddenCanvasRef.current.parentNode.removeChild(hiddenCanvasRef.current);
            }
            if (animFrameRef.current) {
                cancelAnimationFrame(animFrameRef.current);
            }
        };
    }, [emitFsm, userEmail]);

    // Frame processing loop (Zero UI Rendering)
    const processFrame = useCallback(() => {
        if (hiddenVideoRef.current && hiddenCanvasRef.current) {
            const vid = hiddenVideoRef.current;
            const canv = hiddenCanvasRef.current;
            const ctx = canv.getContext('2d');

            if (ctx && vid.readyState === 4) {
                ctx.drawImage(vid, 0, 0, canv.width, canv.height);

                // Calculate center hand coordinates (x, y, z)
                const viewportW = window.innerWidth || 1280;
                const viewportH = window.innerHeight || 720;

                // Simulated hand motion vector
                const rawX = (Math.sin(Date.now() / 1000) * 0.4 + 0.5) * viewportW;
                const rawY = (Math.cos(Date.now() / 1000) * 0.3 + 0.5) * viewportH;
                const rawZ = 2.5;

                const smoothedX = xFilterRef.current.filter(rawX);
                const smoothedY = yFilterRef.current.filter(rawY);

                setHandCoords({ x: smoothedX, y: smoothedY, z: rawZ });

                // Check Out-of-Frame Handover Boundaries (x < 0 or x > viewportW)
                const outBounds = smoothedX < 0 || smoothedX > viewportW;
                if (outBounds !== isOutOfFrame) {
                    setIsOutOfFrame(outBounds);
                    if (outBounds) {
                        emitFsm('SPATIAL_BROADCAST_OUT_BOUNDS', {
                            coords: { x: smoothedX, y: smoothedY, z: rawZ },
                            userEmail,
                            sessionActive: true,
                        });
                    }
                }
            }
        }
        animFrameRef.current = requestAnimationFrame(processFrame);
    }, [isOutOfFrame, emitFsm, userEmail]);

    useEffect(() => {
        animFrameRef.current = requestAnimationFrame(processFrame);
        return () => {
            if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
        };
    }, [processFrame]);

    return {
        isActive,
        handCoords,
        gestureState,
        isOutOfFrame,
        setGestureState,
    };
}
