import React from 'react';
import { FSM_STATES } from '../fsm/spatialFSM';
import { CheckCircle2, AlertTriangle, ArrowRight, ShieldCheck, Zap } from 'lucide-react';

const STATE_ORDER = [
    { key: FSM_STATES.IDLE, label: 'IDLE' },
    { key: FSM_STATES.SENDER_GRABBED, label: 'SENDER_GRABBED' },
    { key: FSM_STATES.ULTRASONIC_BROADCASTING, label: 'ULTRASONIC_BROADCASTING' },
    { key: FSM_STATES.GESTURE_DISTANCE_CHECK, label: 'GESTURE_DISTANCE_CHECK' },
    { key: FSM_STATES.OTP_PENDING, label: 'OTP_PENDING' },
    { key: FSM_STATES.TIME_EXTENDED, label: 'TIME_EXTENDED (Optional)' },
    { key: FSM_STATES.DECRYPT_AND_LOCAL_SQL_WRITE, label: 'DECRYPT_AND_LOCAL_SQL_WRITE' },
    { key: FSM_STATES.NOTIFY_SENDER_SUCCESS, label: 'NOTIFY_SENDER_SUCCESS' },
    { key: FSM_STATES.AUTO_DELETE_CLOUD_BUFFER, label: 'AUTO_DELETE_CLOUD_BUFFER' },
];

export default function FsmStateTracker({ currentState, logs = [], onReset }) {
    const activeIndex = STATE_ORDER.findIndex((s) => s.key === currentState);

    return (
        <div className="glass-panel" style={{ padding: '1.25rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Zap size={20} color="var(--primary)" />
                    <h3 style={{ fontSize: '1.1rem', fontWeight: 700 }}>
                        Finite State Machine (FSM) Engine
                    </h3>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <span className="badge badge-purple">
                        ACTIVE STATE: {currentState}
                    </span>
                    {onReset && (
                        <button className="btn-secondary" onClick={onReset} style={{ padding: '0.25rem 0.65rem', fontSize: '0.75rem' }}>
                            Reset FSM
                        </button>
                    )}
                </div>
            </div>

            {/* State Machine Step Nodes */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem', marginBottom: '1.25rem' }}>
                {STATE_ORDER.map((item, idx) => {
                    const isPassed = activeIndex >= 0 && idx < activeIndex;
                    const isActive = item.key === currentState;

                    let borderStyle = '1px solid var(--border-color)';
                    let bgStyle = 'rgba(15, 23, 42, 0.6)';
                    let badgeColor = 'var(--text-muted)';

                    if (isActive) {
                        borderStyle = '2px solid var(--primary)';
                        bgStyle = 'rgba(56, 189, 248, 0.15)';
                        badgeColor = 'var(--primary)';
                    } else if (isPassed) {
                        borderStyle = '1px solid rgba(74, 222, 128, 0.4)';
                        bgStyle = 'rgba(74, 222, 128, 0.08)';
                        badgeColor = 'var(--accent-green)';
                    }

                    return (
                        <div
                            key={item.key}
                            style={{
                                background: bgStyle,
                                border: borderStyle,
                                borderRadius: '10px',
                                padding: '0.75rem',
                                position: 'relative',
                                transition: 'all 0.3s ease',
                            }}
                            className={isActive ? 'glow-primary' : ''}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
                                <span style={{ fontSize: '0.7rem', fontWeight: 800, color: badgeColor, fontFamily: 'var(--font-mono)' }}>
                                    STEP 0{idx + 1}
                                </span>
                                {isPassed && <CheckCircle2 size={14} color="var(--accent-green)" />}
                                {isActive && <div className="animate-pulse-glow" style={{ width: '8px', height: '8px', borderRadius: '50%', background: 'var(--primary)' }} />}
                            </div>

                            <div style={{ fontSize: '0.78rem', fontWeight: 700, wordBreak: 'break-word', color: isActive ? '#fff' : badgeColor }}>
                                {item.label}
                            </div>
                        </div>
                    );
                })}
            </div>

            {/* Realtime FSM Log Audit Feed */}
            <div style={{ background: 'rgba(9, 13, 22, 0.95)', borderRadius: '10px', padding: '0.85rem', border: '1px solid var(--border-color)' }}>
                <h4 style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '0.5rem', fontFamily: 'var(--font-mono)' }}>
                    &gt;_ FSM TRANSITION EVENT LOG
                </h4>
                <div style={{ maxHeight: '140px', overflowY: 'auto', fontFamily: 'var(--font-mono)', fontSize: '0.75rem' }}>
                    {logs.length === 0 ? (
                        <div style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>
                            No transition events recorded yet. Click "Grab Data" on Sender to trigger FSM pipeline.
                        </div>
                    ) : (
                        logs.map((log, i) => (
                            <div key={i} style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.35rem', color: log.type === 'error' ? 'var(--accent-rose)' : log.type === 'success' ? 'var(--accent-green)' : log.type === 'warning' ? 'var(--accent-amber)' : 'var(--text-main)' }}>
                                <span style={{ color: 'var(--text-muted)' }}>[{log.time}]</span>
                                <span style={{ fontWeight: 700 }}>[{log.state}]</span>
                                <span>{log.message}</span>
                            </div>
                        ))
                    )}
                </div>
            </div>
        </div>
    );
}
