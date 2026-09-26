import React, { useRef, useEffect, useState } from 'react';
import { Camera, Eye, Hand, Lock, CheckCircle2 } from 'lucide-react';
import { analyzeCameraGesture } from '../services/distanceAndGesture';

export default function GestureCamera({ onGestureDetected, currentGesture = 'CLOSED' }) {
    const videoRef = useRef(null);
    const canvasRef = useRef(null);
    const [cameraActive, setCameraActive] = useState(false);
    const [telemetry, setTelemetry] = useState({ gesture: currentGesture, confidence: 85, avgLuminance: 90 });

    useEffect(() => {
        let stream = null;
        let intervalId = null;

        async function initCamera() {
            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    video: { width: 320, height: 240, facingMode: 'user' },
                });
                if (videoRef.current) {
                    videoRef.current.srcObject = stream;
                    setCameraActive(true);
                }

                intervalId = setInterval(() => {
                    if (videoRef.current && canvasRef.current) {
                        const res = analyzeCameraGesture(videoRef.current, canvasRef.current);
                        setTelemetry(res);
                        if (onGestureDetected) {
                            onGestureDetected(res.gesture);
                        }
                    }
                }, 500);
            } catch (err) {
                console.warn('Camera preview not accessible, using interactive gesture toggle mode:', err.message);
                setCameraActive(false);
            }
        }

        initCamera();

        return () => {
            if (intervalId) clearInterval(intervalId);
            if (stream) {
                stream.getTracks().forEach((track) => track.stop());
            }
        };
    }, []);

    return (
        <div style={{ background: 'rgba(15, 23, 42, 0.9)', borderRadius: '12px', padding: '1rem', border: '1px solid var(--border-color)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Camera size={18} color="var(--primary)" />
                    <span style={{ fontSize: '0.85rem', fontWeight: 700 }}>
                        Hand Gesture Detector (Web Cam & Sensor)
                    </span>
                </div>
                <span className={cameraActive ? 'badge badge-green' : 'badge badge-amber'}>
                    {cameraActive ? 'LIVE SENSOR' : 'INTERACTIVE SIMULATOR'}
                </span>
            </div>

            <div style={{ position: 'relative', width: '100%', height: '160px', borderRadius: '10px', overflow: 'hidden', background: '#090d16', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {cameraActive ? (
                    <>
                        <video ref={videoRef} autoPlay playsInline muted style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        <canvas ref={canvasRef} width={320} height={240} style={{ display: 'none' }} />
                    </>
                ) : (
                    <div style={{ textAlign: 'center', padding: '1rem' }}>
                        <Hand size={40} color={currentGesture === 'OPEN' ? 'var(--accent-green)' : 'var(--primary)'} className="animate-pulse-glow" style={{ marginBottom: '0.5rem' }} />
                        <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                            Interactive Hand Gesture Detector
                        </p>
                    </div>
                )}

                {/* Bounding Mesh Overlay */}
                <div
                    style={{
                        position: 'absolute',
                        inset: '16px',
                        border: `2px dashed ${currentGesture === 'OPEN' ? '#4ade80' : '#38bdf8'}`,
                        borderRadius: '8px',
                        pointerEvents: 'none',
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        padding: '8px',
                    }}
                >
                    <span style={{ fontSize: '0.7rem', color: '#fff', background: 'rgba(0,0,0,0.6)', padding: '2px 6px', borderRadius: '4px', fontFamily: 'var(--font-mono)' }}>
                        GESTURE: {currentGesture === 'OPEN' ? 'OPEN HAND (LIGHT)' : 'CLOSE HAND'}
                    </span>
                    <span style={{ fontSize: '0.7rem', color: '#fff', background: 'rgba(0,0,0,0.6)', padding: '2px 6px', borderRadius: '4px', fontFamily: 'var(--font-mono)' }}>
                        CONF: {telemetry.confidence}%
                    </span>
                </div>
            </div>

            {/* Manual Gesture Override Selector */}
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem' }}>
                <button
                    onClick={() => onGestureDetected && onGestureDetected('OPEN')}
                    className={currentGesture === 'OPEN' ? 'btn-primary' : 'btn-secondary'}
                    style={{ flex: 1, fontSize: '0.75rem', padding: '0.4rem' }}
                >
                    <Hand size={14} /> Open Hand to Light
                </button>
                <button
                    onClick={() => onGestureDetected && onGestureDetected('CLOSED')}
                    className={currentGesture === 'CLOSED' ? 'btn-primary' : 'btn-secondary'}
                    style={{ flex: 1, fontSize: '0.75rem', padding: '0.4rem' }}
                >
                    <Lock size={14} /> Close Hand Gesture
                </button>
            </div>
        </div>
    );
}
