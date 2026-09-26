import React, { useState, useEffect } from 'react';
import { HardDrive, Trash2, Download, FileCheck, RefreshCw, Database } from 'lucide-react';
import { getAllReceivedFiles, deleteReceivedFile, clearAllLocalFiles } from '../services/db';

export default function LocalSqlVault() {
    const [files, setFiles] = useState([]);

    const loadLocalFiles = async () => {
        try {
            const records = await getAllReceivedFiles();
            setFiles(records);
        } catch (err) {
            console.error('Failed to load IndexedDB records:', err);
        }
    };

    useEffect(() => {
        loadLocalFiles();
    }, []);

    const handleDelete = async (id) => {
        await deleteReceivedFile(id);
        loadLocalFiles();
    };

    const handleClearAll = async () => {
        if (window.confirm('Clear all local SQL records from IndexedDB?')) {
            await clearAllLocalFiles();
            loadLocalFiles();
        }
    };

    const handleDownloadFile = (file) => {
        const blob = new Blob([file.decrypted_content], { type: 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = file.file_name || 'decrypted_spatial_data.bin';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    };

    return (
        <div className="glass-panel" style={{ padding: '1.5rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <HardDrive size={22} color="var(--accent-green)" />
                    <div>
                        <h2 style={{ fontSize: '1.25rem', fontWeight: 800 }}>
                            Receiver Local SQL Database (IndexedDB / Dexie.js)
                        </h2>
                        <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                            Zero-Knowledge Local Storage &bull; Decrypted Binary Payload Vault
                        </p>
                    </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <button onClick={loadLocalFiles} className="btn-secondary" style={{ padding: '0.45rem 0.85rem', fontSize: '0.8rem' }}>
                        <RefreshCw size={14} /> Refresh Vault
                    </button>
                    {files.length > 0 && (
                        <button onClick={handleClearAll} className="btn-danger" style={{ padding: '0.45rem 0.85rem', fontSize: '0.8rem' }}>
                            <Trash2 size={14} /> Clear Local DB
                        </button>
                    )}
                </div>
            </div>

            {files.length === 0 ? (
                <div style={{ background: 'rgba(9, 13, 22, 0.9)', padding: '3rem', textAlign: 'center', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
                    <Database size={40} color="var(--text-muted)" style={{ marginBottom: '0.75rem' }} />
                    <h3 style={{ fontSize: '1rem', fontWeight: 700, marginBottom: '0.25rem' }}>
                        No Local SQL Records Found
                    </h3>
                    <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                        Complete a successful Receiver spatial transfer with valid 6-digit OTP to write decrypted payloads into Local SQL.
                    </p>
                </div>
            ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1rem' }}>
                    {files.map((file) => (
                        <div
                            key={file.id}
                            style={{
                                background: 'rgba(15, 23, 42, 0.8)',
                                borderRadius: '12px',
                                padding: '1rem',
                                border: '1px solid var(--border-color)',
                                display: 'flex',
                                flexDirection: 'column',
                                justify: 'space-between',
                            }}
                        >
                            <div>
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                                    <span className="badge badge-green">LOCAL SQL RECORD #{file.id}</span>
                                    <span className="badge badge-blue">{file.mode}</span>
                                </div>

                                <div style={{ fontSize: '0.95rem', fontWeight: 800, color: 'var(--primary)', marginBottom: '0.35rem', wordBreak: 'break-all' }}>
                                    {file.file_name}
                                </div>

                                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '0.75rem', fontFamily: 'var(--font-mono)' }}>
                                    Size: {(file.file_size / 1024).toFixed(1)} KB &bull; Dist: {file.distance_meters}m
                                    <br />
                                    Sender: {file.sender_email}
                                    <br />
                                    Received: {new Date(file.received_at).toLocaleString()}
                                </div>

                                <div style={{ background: 'rgba(9, 13, 22, 0.9)', padding: '0.5rem', borderRadius: '6px', fontSize: '0.7rem', fontFamily: 'var(--font-mono)', color: 'var(--accent-purple)', wordBreak: 'break-all', marginBottom: '0.75rem' }}>
                                    Payload: {file.decrypted_content}
                                </div>
                            </div>

                            <div style={{ display: 'flex', gap: '0.5rem' }}>
                                <button
                                    onClick={() => handleDownloadFile(file)}
                                    className="btn-primary"
                                    style={{ flex: 1, padding: '0.45rem', fontSize: '0.8rem' }}
                                >
                                    <Download size={14} /> Download Payload
                                </button>
                                <button
                                    onClick={() => handleDelete(file.id)}
                                    className="btn-danger"
                                    style={{ padding: '0.45rem 0.65rem' }}
                                >
                                    <Trash2 size={14} />
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
