import React from 'react';
import { FileText, UserCheck, ShieldCheck, Sparkles } from 'lucide-react';

export default function FileCardUI({ senderName = 'aries', fileName = 'spatial_sensor_telemetry.json', fileSize = 245800, distanceMeters = 2.5 }) {
    return (
        <div className="glow-primary" style={{ background: 'linear-gradient(135deg, rgba(15,23,42,0.9), rgba(30,41,59,0.9))', borderRadius: '12px', padding: '1.25rem', border: '1px solid var(--primary)', marginBottom: '1rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem' }}>
                <span className="badge badge-green" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                    <Sparkles size={14} /> ACTIVE PROXIMITY SIGNAL
                </span>
                <span style={{ fontSize: '0.8rem', fontFamily: 'var(--font-mono)', color: 'var(--accent-green)', fontWeight: 700 }}>
                    {distanceMeters.toFixed(1)}m
                </span>
            </div>

            <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#fff', marginBottom: '0.25rem' }}>
                "{senderName} send a data"
            </div>

            <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.5rem' }}>
                <FileText size={16} color="var(--primary)" />
                <span style={{ fontWeight: 600, color: 'var(--primary)' }}>{fileName}</span>
                <span>({(fileSize / 1024).toFixed(1)} KB)</span>
            </div>
        </div>
    );
}
