import React, { useState } from 'react';
import { Sparkles, FileText, HardDrive, Shield } from 'lucide-react';
import { FSM_EVENTS, FSM_STATES } from '../../fsm/transferFSM';
import { playUltrasonicChirp } from '../../services/audioUtils';
import { pushTransferToFirebase } from '../../services/firebase';
import { encryptPayloadAES256 } from '../../utils/crypto';

export default function DataGrabber({ fsmState, dispatchFsm, mode, senderName }) {
    const [selectedFile, setSelectedFile] = useState({
        name: 'spatial_sensor_telemetry.json',
        size: 245800,
        type: 'application/json',
    });

    const handleGrabData = async () => {
        const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
        const rawContent = `RAW_SPATIAL_TELEMETRY_DATA_UUID_${Date.now()}_MODE_${mode}_SENDER_${senderName}`;
        const encryptedData = await encryptPayloadAES256(rawContent, otpCode);

        dispatchFsm({
            type: FSM_EVENTS.GRAB_DATA,
            payload: {
                fileName: selectedFile.name,
                fileSize: selectedFile.size,
                encryptedData,
                mode,
                senderName,
                otpCode,
            },
        });

        playUltrasonicChirp(19200, 60);
        dispatchFsm({ type: FSM_EVENTS.START_ULTRASONIC });

        const tid = `transfer_${Date.now()}`;
        await pushTransferToFirebase(tid, {
            sender_name: senderName,
            sender_uid: 'usr_9981',
            status: 'SENDER_GRABBED',
            distance_meters: 2.5,
            timer_remaining_sec: 60,
            otp_code_hash: 'e10adc3949ba59abbe56e057f20f883e',
            encrypted_data: encryptedData,
            network_status: 'NORMAL',
            time_extended: false,
            fileName: selectedFile.name,
            fileSize: selectedFile.size,
        });
    };

    return (
        <div style={{ background: 'rgba(15, 23, 42, 0.6)', borderRadius: '12px', padding: '1.25rem', border: '1px solid var(--border-color)' }}>
            <h3 style={{ fontSize: '0.95rem', fontWeight: 700, marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <FileText size={16} color="var(--primary)" /> Staged Data Payload
            </h3>

            <div style={{ background: 'rgba(9, 13, 22, 0.8)', padding: '0.85rem', borderRadius: '10px', marginBottom: '1rem', border: '1px solid var(--border-color)' }}>
                <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--primary)', marginBottom: '0.25rem' }}>
                    {selectedFile.name}
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                    Size: {(selectedFile.size / 1024).toFixed(1)} KB &bull; Mode: {mode}
                </div>
            </div>

            <button
                onClick={handleGrabData}
                className="btn-primary animate-pulse-glow"
                disabled={fsmState.currentState !== FSM_STATES.IDLE}
                style={{ width: '100%', padding: '0.85rem', fontSize: '1rem' }}
            >
                <Sparkles size={20} /> Grab Data &amp; Emit Ultrasonic Signal
            </button>
        </div>
    );
}
