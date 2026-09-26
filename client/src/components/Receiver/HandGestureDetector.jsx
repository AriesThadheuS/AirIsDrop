import React from 'react';
import { Camera, Hand, Lock, Sun, AlertTriangle } from 'lucide-react';
import { useAirIsDropCamera } from '../../hooks/useAirIsDropCamera';

export default function HandGestureDetector({ onGestureDetected, onFsmEvent }) {
    const {
        videoRef,
        canvasRef,
        isCameraReady,
        cameraError,
        distanceMeters,
        isWithin10m,
        handGesture,
        luminance,
        lowLightAlert,
        stopCamera,
        restartCamera,
    } = useAirIsDropCamera({ onFsmEvent, targetFps: 15 });

    const handleManualGestureToggle = (gest) => {
        if (onGestureDetected) onGestureDetected(gest);
    };

    return (
        <div style={{ background: 'rgba(15, 23, 42, 0.9)', borderRadius: '12px', padding: '1rem', border: '1px solid var(--border-color)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Camera size={18} color="var(--primary)" />
                    <span style={{ fontSize: '0.85rem', fontWeight: 700 }}>
                        Hand &amp; Light Sensor Engine
                    </span>
                </div>
                <span className={isCameraReady ? 'badge badge-green' : 'badge badge-amber'}>
                    {isCameraReady ? 'WEBGL CAMERA ACTIVE' : 'SIMULATOR MODE'}
                </span>
            </div>

            {/* Video Viewport Container */}
            <div style={{ position: 'relative', width: '100%', height: '160px', borderRadius: '10px', overflow: 'hidden', background: '#090d16', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: isCameraReady ? 'block' : 'none' }}
                />
                <canvas ref={canvasRef} style={{ display: 'none' }} />

                {!isCameraReady && (
                    <div style={{ textAlign: 'center', padding: '1rem' }}>
                        <Hand size={36} color={handGesture === 'OPEN' ? 'var(--accent-green)' : 'var(--primary)'} className="animate-pulse-glow" style={{ marginBottom: '0.5rem' }} />
                        <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                            {cameraError || 'Initializing Camera Stream...'}
                        </p>
                    </div>
                )}

                {/* Telemetry Overlay */}
                {isCameraReady && (
                    <div style={{ position: 'absolute', bottom: '8px', left: '8px', right: '8px', background: 'rgba(9,13,22,0.85)', backdropFilter: 'blur(4px)', padding: '0.4rem 0.6rem', borderRadius: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.75rem', fontFamily: 'var(--font-mono)' }}>
                        <span style={{ color: 'var(--accent-green)', fontWeight: 700 }}>
                            EST: {distanceMeters.toFixed(1)}m
                        </span>
                        <span style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', color: luminance < 35 ? 'var(--accent-amber)' : 'var(--text-muted)' }}>
                            <Sun size={12} /> Lux: {Math.round(luminance)}
                        </span>
                        <span style={{ fontWeight: 700, color: handGesture === 'OPEN' ? 'var(--accent-green)' : 'var(--primary)' }}>
                            GESTURE: {handGesture}
                        </span>
                    </div>
                )}
            </div>

            {/* Low Light Warning Alert */}
            {lowLightAlert && (
                <div style={{ marginTop: '0.5rem', padding: '0.5rem', background: 'rgba(251,191,36,0.15)', border: '1px solid var(--accent-amber)', borderRadius: '6px', fontSize: '0.75rem', color: 'var(--accent-amber)', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <AlertTriangle size={14} />
                    <span>{lowLightAlert}</span>
                </div>
            )}

            {/* Manual Toggle Fallback Buttons */}
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem' }}>
                <button
                    onClick={() => handleManualGestureToggle('OPEN')}
                    className={handGesture === 'OPEN' ? 'btn-primary' : 'btn-secondary'}
                    style={{ flex: 1, fontSize: '0.75rem', padding: '0.4rem' }}
                >
                    <Hand size={14} /> Open Hand to Light
                </button>
                <button
                    onClick={() => handleManualGestureToggle('CLOSED')}
                    className={handGesture === 'CLOSED' ? 'btn-primary' : 'btn-secondary'}
                    style={{ flex: 1, fontSize: '0.75rem', padding: '0.4rem' }}
                >
                    <Lock size={14} /> Close Hand Gesture
                </button>
            </div>
        </div>
    );
}
