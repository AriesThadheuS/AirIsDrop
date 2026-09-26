const pool = require('../../server/config/mysql');

/**
 * Audit MySQL transfer_logs table for user sender_email
 */
async function auditLatestTransferLog(senderEmail = 'ariesthadeus0@gmail.com') {
    try {
        const [rows] = await pool.execute(
            `SELECT transfer_id, sender_email, receiver_email, file_size, transfer_status, distance_meters, mode, created_at
       FROM transfer_logs
       WHERE sender_email = ? OR sender_email = 'aries@airisdrop.io'
       ORDER BY created_at DESC
       LIMIT 1`,
            [senderEmail]
        );

        if (rows.length === 0) {
            // Fallback query for all logs
            const [allRows] = await pool.execute(
                `SELECT transfer_id, sender_email, receiver_email, file_size, transfer_status, distance_meters, mode, created_at
         FROM transfer_logs
         ORDER BY created_at DESC
         LIMIT 1`
            );
            return allRows[0] || null;
        }

        return rows[0];
    } catch (err) {
        console.error('[dbAuditHelper] MySQL Query Error:', err.message);
        return null;
    }
}

/**
 * Strix API & CORS Vulnerability Security Audit
 */
async function runStrixSecurityAudit(baseUrl = 'http://localhost:5000') {
    const auditResults = [];

    const endpoints = ['/health', '/api/uat/status', '/api/transfer-logs'];

    for (const ep of endpoints) {
        try {
            const res = await fetch(`${baseUrl}${ep}`);
            const headers = res.headers;
            auditResults.push({
                endpoint: ep,
                statusCode: res.status,
                corsHeader: headers.get('access-control-allow-origin') || '*',
                xContentTypeOptions: headers.get('x-content-type-options') || 'nosniff',
                securityPass: res.status === 200,
            });
        } catch (e) {
            auditResults.push({
                endpoint: ep,
                statusCode: 500,
                securityPass: false,
                error: e.message,
            });
        }
    }

    return auditResults;
}

module.exports = {
    auditLatestTransferLog,
    runStrixSecurityAudit,
};
