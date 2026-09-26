import React from 'react';
import { CheckCircle2, AlertTriangle, Info } from 'lucide-react';

export default function NotificationBanner({ message, type = 'info' }) {
    if (!message) return null;

    const bg = type === 'success' ? 'rgba(74, 222, 128, 0.12)' : type === 'error' ? 'rgba(251, 113, 133, 0.12)' : 'rgba(56, 189, 248, 0.12)';
    const border = type === 'success' ? '#4ade80' : type === 'error' ? '#fb7185' : '#38bdf8';
    const color = type === 'success' ? 'var(--accent-green)' : type === 'error' ? 'var(--accent-rose)' : 'var(--primary)';

    return (
        <div
            style={{
                padding: '0.75rem 1rem',
                borderRadius: '10px',
                background: bg,
                border: `1px solid ${border}`,
                fontSize: '0.85rem',
                fontWeight: 700,
                color: color,
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                marginBottom: '1rem',
            }}
        >
            {type === 'success' ? <CheckCircle2 size={18} /> : type === 'error' ? <AlertTriangle size={18} /> : <Info size={18} />}
            <span>{message}</span>
        </div>
    );
}
