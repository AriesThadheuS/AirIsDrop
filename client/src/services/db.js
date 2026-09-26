import Dexie from 'dexie';

// Initialize Dexie IndexedDB instance (Local SQL Database for Web Client)
export const db = new Dexie('AirIsDropLocalDB');

db.version(1).stores({
    received_files: '++id, transfer_id, file_name, sender_email, receiver_email, mode, received_at',
});

/**
 * Save decrypted spatial payload into Receiver's Local SQL Database
 */
export async function saveReceivedFile(fileRecord) {
    try {
        const id = await db.received_files.add({
            transfer_id: fileRecord.transfer_id || `TR-${Date.now()}`,
            file_name: fileRecord.file_name || 'transferred_payload.bin',
            file_size: fileRecord.file_size || 1048576,
            sender_email: fileRecord.sender_email || 'aries@airisdrop.io',
            receiver_email: fileRecord.receiver_email || 'receiver@airisdrop.io',
            decrypted_content: fileRecord.decrypted_content || 'RAW_DECRYPTED_BINARY_STREAM_0x9948',
            mode: fileRecord.mode || 'SISO',
            distance_meters: fileRecord.distance_meters || 2.5,
            received_at: new Date().toISOString(),
        });
        console.log(`[Local SQL] Saved file record #${id} to IndexedDB`);
        return id;
    } catch (err) {
        console.error('[Local SQL] Failed to save file:', err);
        throw err;
    }
}

/**
 * Get all received files from Local SQL DB
 */
export async function getAllReceivedFiles() {
    return await db.received_files.orderBy('received_at').reverse().toArray();
}

/**
 * Delete a file record by ID
 */
export async function deleteReceivedFile(id) {
    return await db.received_files.delete(id);
}

/**
 * Clear all local SQL records
 */
export async function clearAllLocalFiles() {
    return await db.received_files.clear();
}
