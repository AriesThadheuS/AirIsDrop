import Dexie from 'dexie';

export const localDb = new Dexie('AirIsDropLocalDB');

localDb.version(1).stores({
    received_files: '++id, transfer_id, file_name, sender_email, receiver_email, mode, received_at',
});

export async function saveReceivedFileToLocalSql(fileRecord) {
    try {
        const id = await localDb.received_files.add({
            transfer_id: fileRecord.transfer_id || `TR-${Date.now()}`,
            file_name: fileRecord.file_name || 'decrypted_payload.bin',
            file_size: fileRecord.file_size || 1048576,
            sender_email: fileRecord.sender_email || 'aries@airisdrop.io',
            receiver_email: fileRecord.receiver_email || 'receiver@airisdrop.io',
            decrypted_content: fileRecord.decrypted_content || 'DECRYPTED_BINARY_STREAM_0x9948',
            mode: fileRecord.mode || 'SISO',
            distance_meters: fileRecord.distance_meters || 2.5,
            received_at: new Date().toISOString(),
        });
        console.log(`[LocalSQL Service] Saved file #${id} to IndexedDB`);
        return id;
    } catch (err) {
        console.error('[LocalSQL Service] Save failed:', err);
        throw err;
    }
}

export async function getAllLocalFiles() {
    return await localDb.received_files.orderBy('received_at').reverse().toArray();
}

export async function deleteLocalFile(id) {
    return await localDb.received_files.delete(id);
}

export async function clearAllLocalFiles() {
    return await localDb.received_files.clear();
}
