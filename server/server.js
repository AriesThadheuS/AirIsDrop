require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const authRoutes = require('./routes/authRoutes');
const auditRoutes = require('./routes/auditRoutes');
const pool = require('./config/mysql');

const app = express();
const PORT = parseInt(process.env.PORT) || 5000;
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';

app.use(cors({ origin: CORS_ORIGIN }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

const uatConfig = require('./config/uatConfig');

// Health Endpoint
app.get('/health', async (req, res) => {
    let dbStatus = 'ok';
    try {
        await pool.execute('SELECT 1');
    } catch (e) {
        dbStatus = `error: ${e.message}`;
    }

    res.json({
        status: 'ok',
        system: 'AirIsDrop Spatial Transfer Server',
        timestamp: new Date().toISOString(),
        db: dbStatus,
    });
});

// UAT Deployment Status Endpoint
app.get('/api/uat/status', async (req, res) => {
    let dbStatus = 'ok';
    try {
        await pool.execute('SELECT 1');
    } catch (e) {
        dbStatus = `error: ${e.message}`;
    }

    res.json({
        uat_status: 'UAT_ACTIVE',
        config: uatConfig,
        db_connectivity: dbStatus,
        timestamp: new Date().toISOString(),
    });
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/transfer-logs', auditRoutes);

// Static client build serving
const clientDist = path.join(__dirname, '..', 'client', 'dist');
if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api') || req.path === '/health') return next();
        res.sendFile(path.join(clientDist, 'index.html'));
    });
}

app.listen(PORT, () => {
    console.log(`[AirIsDrop Server] Running on port ${PORT}`);
});

module.exports = app;
