import React from 'react';
import { Radio, Database, ShieldCheck, Cpu, HardDrive, Wifi, Sparkles, UserCheck } from 'lucide-react';

export default function Header({ activeTab, setActiveTab, mode, setMode, senderName }) {
    return (
        <header className="glass-panel" style={{ padding: '1rem 1.5rem', marginBottom: '1.5rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '1rem' }}>
                {/* Brand Title */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                    <div
                        className="glow-primary"
                        style={{
                            width: '42px',
                            height: '42px',
                            borderRadius: '12px',
                            background: 'linear-gradient(135deg, #0284c7, #38bdf8)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: '#fff'
                        }}
                    >
                        <Radio size={24} className="animate-pulse-glow" />
                    </div>
                    <div>
                        <h1 style={{ fontSize: '1.4rem', fontWeight: 800, background: 'linear-gradient(135deg, #38bdf8, #c084fc)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>
                            AirIsDrop <span style={{ fontSize: '0.75rem', padding: '2px 8px', borderRadius: '6px', background: 'rgba(56, 189, 248, 0.2)', color: '#38bdf8', WebkitTextFillColor: 'initial', fontWeight: 700 }}>v3.0</span>
                        </h1>
                        <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                            Spatial Hand-Grab Transfer Engine &bull; Ultrasonic Acoustic Trigger
                        </p>
                    </div>
                </div>

                {/* User Identity & Mode Switcher */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                    {/* Active User Badge */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.4rem 0.8rem', background: 'rgba(15, 23, 42, 0.6)', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
                        <UserCheck size={16} color="var(--accent-green)" />
                        <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>{senderName}</span>
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>(Sender)</span>
                    </div>

                    {/* Mode Switcher (SISO vs SIMO) */}
                    <div style={{ display: 'flex', alignItems: 'center', background: 'rgba(15, 23, 42, 0.8)', padding: '4px', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
                        <button
                            onClick={() => setMode('SISO')}
                            style={{
                                padding: '0.35rem 0.85rem',
                                borderRadius: '8px',
                                border: 'none',
                                background: mode === 'SISO' ? 'linear-gradient(135deg, #0284c7, #38bdf8)' : 'transparent',
                                color: mode === 'SISO' ? '#fff' : 'var(--text-muted)',
                                fontWeight: 700,
                                fontSize: '0.75rem',
                                cursor: 'pointer',
                                transition: 'all 0.2s ease',
                            }}
                        >
                            SISO (1:1)
                        </button>
                        <button
                            onClick={() => setMode('SIMO')}
                            style={{
                                padding: '0.35rem 0.85rem',
                                borderRadius: '8px',
                                border: 'none',
                                background: mode === 'SIMO' ? 'linear-gradient(135deg, #7e22ce, #c084fc)' : 'transparent',
                                color: mode === 'SIMO' ? '#fff' : 'var(--text-muted)',
                                fontWeight: 700,
                                fontSize: '0.75rem',
                                cursor: 'pointer',
                                transition: 'all 0.2s ease',
                            }}
                        >
                            SIMO (1:Many)
                        </button>
                    </div>
                </div>
            </div>

            {/* Navigation Tabs */}
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '1.25rem', overflowX: 'auto', paddingBottom: '4px' }}>
                <button
                    className={activeTab === 'sender' ? 'btn-primary' : 'btn-secondary'}
                    onClick={() => setActiveTab('sender')}
                    style={{ fontSize: '0.85rem', padding: '0.5rem 1rem' }}
                >
                    <Wifi size={16} /> Sender Flow
                </button>

                <button
                    className={activeTab === 'receiver' ? 'btn-primary' : 'btn-secondary'}
                    onClick={() => setActiveTab('receiver')}
                    style={{ fontSize: '0.85rem', padding: '0.5rem 1rem' }}
                >
                    <Sparkles size={16} /> Receiver Flow
                </button>

                <button
                    className={activeTab === 'fsm' ? 'btn-primary' : 'btn-secondary'}
                    onClick={() => setActiveTab('fsm')}
                    style={{ fontSize: '0.85rem', padding: '0.5rem 1rem' }}
                >
                    <Cpu size={16} /> FSM Engine
                </button>

                <button
                    className={activeTab === 'audit' ? 'btn-primary' : 'btn-secondary'}
                    onClick={() => setActiveTab('audit')}
                    style={{ fontSize: '0.85rem', padding: '0.5rem 1rem' }}
                >
                    <Database size={16} /> MySQL Audit Logs
                </button>

                <button
                    className={activeTab === 'local_sql' ? 'btn-primary' : 'btn-secondary'}
                    onClick={() => setActiveTab('local_sql')}
                    style={{ fontSize: '0.85rem', padding: '0.5rem 1rem' }}
                >
                    <HardDrive size={16} /> Local SQL Vault
                </button>
            </div>
        </header>
    );
}
