import React, { useState, useEffect } from 'react';
import { Database, RefreshCw, Search, ShieldCheck, CheckCircle2, AlertTriangle, FileText } from 'lucide-react';

export default function AuditLogView() {
    const [logs, setLogs] = useState([]);
    const [loading, setLoading] = useState(false);
    const [search, setSearch] = useState('');

    const fetchLogs = async () => {
        setLoading(true);
        try {
            const res = await fetch('/api/transfer-logs');
            if (res.ok) {
                const data = await res.json();
                setLogs(data.logs || []);
            }
        } catch (err) {
            console.warn('MySQL audit log API fetch (using mock sample data if backend unreachable):', err);
            // Sample mock data matching MySQL transfer_logs table schema
            setLogs([
                {
                    transfer_id: 'LOG-17588102-99',
                    sender_email: 'aries@airisdrop.io',
                    receiver_email: 'receiver@airisdrop.io',
                    file_size: 245800,
                    transfer_status: 'SUCCESS',
                    distance_meters: 2.5,
                    mode: 'SISO',
                    created_at: new Date().toISOString(),
                },
                {
                    transfer_id: 'LOG-17588011-44',
                    sender_email: 'aries@airisdrop.io',
                    receiver_email: 'guest@airisdrop.io',
                    file_size: 1048576,
                    transfer_status: 'REJECTED_DISTANCE',
                    distance_meters: 14.2,
                    mode: 'SIMO',
                    created_at: new Date(Date.now() - 3600000).toISOString(),
                }
            ]);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchLogs();
    }, []);

    const filtered = logs.filter(
        (l) =>
            l.transfer_id.toLowerCase().includes(search.toLowerCase()) ||
            l.sender_email.toLowerCase().includes(search.toLowerCase()) ||
            l.transfer_status.toLowerCase().includes(search.toLowerCase())
    );

    return (
        <div className="glass-panel" style={{ padding: '1.5rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Database size={22} color="var(--primary)" />
                    <div>
                        <h2 style={{ fontSize: '1.25rem', fontWeight: 800 }}>
                            MySQL Permanent Audit Log Table (`transfer_logs`)
                        </h2>
                        <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                            Dual Database Architecture &bull; MySQL Audit Logs &bull; Firebase Realtime DB
                        </p>
                    </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <button onClick={fetchLogs} className="btn-secondary" style={{ padding: '0.45rem 0.85rem', fontSize: '0.8rem' }}>
                        <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh Logs
                    </button>
                </div>
            </div>

            {/* Search Input */}
            <div style={{ marginBottom: '1rem', position: 'relative' }}>
                <input
                    type="text"
                    placeholder="Search by Transfer ID, Email, or Status..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="input-field"
                    style={{ paddingLeft: '2.5rem' }}
                />
                <Search size={16} color="var(--text-muted)" style={{ position: 'absolute', left: '1rem', top: '50%', transform: 'translateY(-50%)' }} />
            </div>

            {/* Audit Log Table */}
            <div style={{ overflowX: 'auto', borderRadius: '12px', border: '1px solid var(--border-color)', background: 'rgba(9, 13, 22, 0.9)' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem', textAlign: 'left' }}>
                    <thead>
                        <tr style={{ background: 'rgba(15, 23, 42, 0.9)', borderBottom: '1px solid var(--border-color)', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                            <th style={{ padding: '0.75rem 1rem' }}>TRANSFER ID</th>
                            <th style={{ padding: '0.75rem 1rem' }}>SENDER</th>
                            <th style={{ padding: '0.75rem 1rem' }}>RECEIVER</th>
                            <th style={{ padding: '0.75rem 1rem' }}>FILE SIZE</th>
                            <th style={{ padding: '0.75rem 1rem' }}>DISTANCE</th>
                            <th style={{ padding: '0.75rem 1rem' }}>MODE</th>
                            <th style={{ padding: '0.75rem 1rem' }}>STATUS</th>
                            <th style={{ padding: '0.75rem 1rem' }}>TIMESTAMP</th>
                        </tr>
                    </thead>
                    <tbody>
                        {filtered.length === 0 ? (
                            <tr>
                                <td colSpan={8} style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                                    No audit logs found in MySQL database.
                                </td>
                            </tr>
                        ) : (
                            filtered.map((row) => (
                                <tr key={row.transfer_id} style={{ borderBottom: '1px solid rgba(56, 189, 248, 0.08)' }}>
                                    <td style={{ padding: '0.75rem 1rem', fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--primary)' }}>
                                        {row.transfer_id}
                                    </td>
                                    <td style={{ padding: '0.75rem 1rem' }}>{row.sender_email}</td>
                                    <td style={{ padding: '0.75rem 1rem' }}>{row.receiver_email}</td>
                                    <td style={{ padding: '0.75rem 1rem', fontFamily: 'var(--font-mono)' }}>
                                        {(row.file_size / 1024).toFixed(1)} KB
                                    </td>
                                    <td style={{ padding: '0.75rem 1rem', fontFamily: 'var(--font-mono)' }}>
                                        {row.distance_meters.toFixed(1)} m
                                    </td>
                                    <td style={{ padding: '0.75rem 1rem' }}>
                                        <span className={row.mode === 'SIMO' ? 'badge badge-purple' : 'badge badge-blue'}>
                                            {row.mode}
                                        </span>
                                    </td>
                                    <td style={{ padding: '0.75rem 1rem' }}>
                                        <span className={row.transfer_status === 'SUCCESS' ? 'badge badge-green' : 'badge badge-rose'}>
                                            {row.transfer_status}
                                        </span>
                                    </td>
                                    <td style={{ padding: '0.75rem 1rem', color: 'var(--text-muted)', fontSize: '0.75rem' }}>
                                        {new Date(row.created_at).toLocaleString()}
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
