'use strict';

const path = require('path');
const { execSync } = require('child_process');

function setupHealthReadyRoute(app, pool) {
  app.get('/api/v1/health/ready', async (req, res) => {
    const response = {
      timestamp: new Date().toISOString(),
      status: 'ready',
    };

    try {
      const gitSha = execSync('git rev-parse HEAD', { 
        cwd: path.join(__dirname, '..', '..'), 
        encoding: 'utf-8' 
      }).trim().slice(0, 8);
      response.gitSha = gitSha;
    } catch (err) {
      response.gitSha = 'unknown';
    }

    try {
      if (pool && pool.query) {
        const result = await pool.query('SELECT 1');
        response.postgresql = result ? 'UP' : 'DOWN';
      } else if (pool && pool.getConnection) {
        await new Promise((resolve, reject) => {
          pool.getConnection((err, conn) => {
            if (err) return reject(err);
            conn.query('SELECT 1', (qErr) => {
              conn.release();
              if (qErr) reject(qErr);
              else resolve();
            });
          });
        });
        response.postgresql = 'UP';
      } else {
        response.postgresql = 'UNKNOWN';
      }
    } catch (err) {
      response.postgresql = 'DOWN';
    }

    try {
      if (global.redisClient && global.redisClient.ping) {
        const pong = await global.redisClient.ping();
        response.redis = pong === 'PONG' ? 'UP' : 'DOWN';
      } else {
        response.redis = 'UNKNOWN';
      }
    } catch (err) {
      response.redis = 'DOWN';
    }

    const isReady = response.postgresql === 'UP' && response.redis === 'UP';
    response.ready = isReady;

    return res.status(isReady ? 200 : 503).json(response);
  });
}

module.exports = { setupHealthReadyRoute };
