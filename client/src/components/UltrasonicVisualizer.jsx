import React, { useEffect, useRef } from 'react';
import { Volume2 } from 'lucide-react';

export default function UltrasonicVisualizer({ isActive, frequencyHz = 19200, spectrumData }) {
    const canvasRef = useRef(null);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');

        let animationFrameId;
        let phase = 0;

        const render = () => {
            const width = canvas.width;
            const height = canvas.height;

            ctx.clearRect(0, 0, width, height);

            // Background grid line
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.1)';
            ctx.lineWidth = 1;
            for (let y = 20; y < height; y += 20) {
                ctx.beginPath();
                ctx.moveTo(0, y);
                ctx.lineTo(width, y);
                ctx.stroke();
            }

            if (spectrumData?.fftData) {
                // Render real mic FFT frequency bars
                const fft = spectrumData.fftData;
                const barWidth = width / 64;
                for (let i = 0; i < 64; i++) {
                    const val = fft[i * 4] || 0;
                    const barHeight = (val / 255) * height;

                    const isHighFreq = i >= 48; // High frequency band bin
                    ctx.fillStyle = isHighFreq
                        ? 'rgba(192, 132, 252, 0.85)'
                        : 'rgba(56, 189, 248, 0.6)';

                    ctx.fillRect(i * barWidth, height - barHeight, barWidth - 1, barHeight);
                }
            } else if (isActive) {
                // Synthesize simulated ultrasonic 18kHz-20kHz sine wave chirp
                ctx.beginPath();
                ctx.strokeStyle = '#38bdf8';
                ctx.lineWidth = 3;
                ctx.shadowColor = '#38bdf8';
                ctx.shadowBlur = 12;

                phase += 0.15;
                const midY = height / 2;

                for (let x = 0; x < width; x++) {
                    // Rapid high-frequency sine pulse inside envelope
                    const envelope = Math.sin((x / width) * Math.PI);
                    const y = midY + Math.sin(x * 0.25 + phase) * (height * 0.35) * envelope;
                    if (x === 0) ctx.moveTo(x, y);
                    else ctx.lineTo(x, y);
                }
                ctx.stroke();
                ctx.shadowBlur = 0;
            } else {
                // Idle flat line with subtle noise
                ctx.beginPath();
                ctx.strokeStyle = 'rgba(148, 163, 184, 0.3)';
                ctx.lineWidth = 2;
                ctx.moveTo(0, height / 2);
                ctx.lineTo(width, height / 2);
                ctx.stroke();
            }

            animationFrameId = requestAnimationFrame(render);
        };

        render();

        return () => {
            cancelAnimationFrame(animationFrameId);
        };
    }, [isActive, frequencyHz, spectrumData]);

    return (
        <div style={{ background: 'rgba(15, 23, 42, 0.9)', borderRadius: '12px', padding: '1rem', border: '1px solid var(--border-color)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Volume2 size={18} color={isActive ? 'var(--primary)' : 'var(--text-muted)'} />
                    <span style={{ fontSize: '0.85rem', fontWeight: 700 }}>
                        Ultrasonic Spectrum Visualizer (18kHz - 20kHz)
                    </span>
                </div>
                <span className={isActive ? 'badge badge-blue animate-pulse-glow' : 'badge badge-purple'}>
                    {isActive ? `BROADCASTING @ ${frequencyHz} Hz` : 'STANDBY'}
                </span>
            </div>

            <canvas
                ref={canvasRef}
                width={400}
                height={90}
                style={{ width: '100%', height: '90px', borderRadius: '8px', background: '#090d16' }}
            />

            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '0.5rem', fontSize: '0.7rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                <span>0 Hz</span>
                <span>8 kHz</span>
                <span>15 kHz</span>
                <span style={{ color: 'var(--primary)', fontWeight: 700 }}>18.5 kHz</span>
                <span style={{ color: 'var(--accent-purple)', fontWeight: 700 }}>20.0 kHz</span>
            </div>
        </div>
    );
}
