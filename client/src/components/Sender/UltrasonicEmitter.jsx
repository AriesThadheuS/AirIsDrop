import React, { useState } from 'react';
import { Radio, Volume2 } from 'lucide-react';
import UltrasonicVisualizer from '../UltrasonicVisualizer';

export default function UltrasonicEmitter({ isActive }) {
    const [frequency, setFrequency] = useState(19200);

    return (
        <div style={{ marginTop: '1rem' }}>
            <div style={{ marginBottom: '0.75rem' }}>
                <label style={{ fontSize: '0.8rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.35rem' }}>
                    Ultrasonic Pulse Frequency (18kHz - 20kHz Band)
                </label>
                <input
                    type="range"
                    min={18000}
                    max={20000}
                    step={100}
                    value={frequency}
                    onChange={(e) => setFrequency(Number(e.target.value))}
                    style={{ width: '100%', accentColor: 'var(--primary)' }}
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                    <span>18.0 kHz</span>
                    <span style={{ color: 'var(--primary)', fontWeight: 700 }}>{frequency} Hz</span>
                    <span>20.0 kHz</span>
                </div>
            </div>

            <UltrasonicVisualizer isActive={isActive} frequencyHz={frequency} />
        </div>
    );
}
