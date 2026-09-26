import React from 'react';
import { CheckCircle2, AlertTriangle } from 'lucide-react';
import { validateDistance } from '../../utils/distance';

export default function DistanceValidator({ distanceMeters, setDistanceMeters, senderName = 'aries' }) {
    const check = validateDistance(distanceMeters, senderName);

    return (
        <div style={{ background: 'rgba(15, 23, 42, 0.9)', borderRadius: '12px', padding: '1rem', marginTop: '1rem', border: '1px solid var(--border-color)' }}>
            <label style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-muted)', display: 'block', marginBottom: '0.35rem' }}>
                Proximity Radius Telemetry (0 - 10m Check)
            </label>
            <input
                type="range"
                min={0.5}
                max={15.0}
                step={0.1}
                value={distanceMeters}
                onChange={(e) => setDistanceMeters(Number(e.target.value))}
                style={{ width: '100%', accentColor: check.isValid ? '#4ade80' : '#fb7185' }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', fontFamily: 'var(--font-mono)', marginTop: '0.25rem' }}>
                <span>0.5m</span>
                <span style={{ color: check.isValid ? 'var(--accent-green)' : 'var(--accent-rose)', fontWeight: 800 }}>
                    {distanceMeters.toFixed(1)} meters
                </span>
                <span>15.0m</span>
            </div>

            <div
                style={{
                    marginTop: '0.75rem',
                    padding: '0.75rem',
                    borderRadius: '10px',
                    background: check.isValid ? 'rgba(74, 222, 128, 0.12)' : 'rgba(251, 113, 133, 0.12)',
                    border: `1px solid ${check.isValid ? '#4ade80' : '#fb7185'}`,
                    fontSize: '0.85rem',
                    fontWeight: 700,
                    color: check.isValid ? 'var(--accent-green)' : 'var(--accent-rose)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                }}
            >
                {check.isValid ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />}
                <span>{check.alertText}</span>
            </div>
        </div>
    );
}
