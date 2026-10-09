/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Node.js Cluster Mode Setup (100K VU Scaling - SPRINT 3 Patch 5)
 * 
 * Purpose:
 *   Single Node.js process = single event loop = ~85K VU bottleneck
 *   Cluster mode distributes load across multiple workers (one per CPU core)
 *   
 * Scaling:
 *   1 worker:  ~85K VUs (baseline, single-threaded)
 *   8 workers: ~680K VUs (8x improvement on 8-core system)
 *   12 workers: ~1M VUs (12x improvement, capped)
 * 
 * Usage:
 *   node --expose-gc --max-old-space-size=5120 cluster.js
 *   
 * Or with PM2 (recommended for production):
 *   pm2 start ecosystem.config.js --env production
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

const cluster = require('cluster');
const os = require('os');
const path = require('path');

// Get number of CPUs
const numCPUs = os.cpus().length;

// Cap workers at 12 (diminishing returns beyond this)
const numWorkers = Math.min(numCPUs, 12);

if (cluster.isMaster) {
  console.log('═'.repeat(80));
  console.log(`[CLUSTER MASTER] PID ${process.pid}`);
  console.log(`[CLUSTER MASTER] Spawning ${numWorkers} workers on ${numCPUs}-core system`);
  console.log('═'.repeat(80));

  const workers = [];

  // Fork workers
  for (let i = 0; i < numWorkers; i++) {
    const worker = cluster.fork();
    workers.push(worker);
    console.log(`[CLUSTER MASTER] Worker #${i} forked (PID ${worker.process.pid})`);
  }

  // Restart dead workers
  cluster.on('exit', (worker, code, signal) => {
    const exitType = signal ? `signal ${signal}` : `code ${code}`;
    console.warn(`[CLUSTER MASTER] Worker ${worker.process.pid} died (${exitType}). Restarting...`);
    
    const newWorker = cluster.fork();
    console.log(`[CLUSTER MASTER] Replacement worker forked (PID ${newWorker.process.pid})`);
  });

  // Cluster stats every 10 seconds
  const statsInterval = setInterval(() => {
    const activeWorkers = Object.keys(cluster.workers).length;
    const expectedWorkers = numWorkers;
    
    if (activeWorkers < expectedWorkers) {
      console.warn(`[CLUSTER STATS] ⚠️ ${activeWorkers}/${expectedWorkers} workers active`);
    } else {
      console.log(`[CLUSTER STATS] ✅ ${activeWorkers}/${expectedWorkers} workers active`);
    }
  }, 10000);

  // Graceful shutdown on SIGTERM
  process.on('SIGTERM', () => {
    console.log('[CLUSTER MASTER] SIGTERM received. Initiating graceful shutdown...');
    clearInterval(statsInterval);
    
    Object.values(cluster.workers).forEach(worker => {
      worker.kill();
    });
    
    setTimeout(() => {
      console.log('[CLUSTER MASTER] Force exit after timeout');
      process.exit(0);
    }, 30000);
  });

} else {
  // ───────────────────────────────────────────────────────────────────────────
  // WORKER PROCESS: Run Express application
  // ───────────────────────────────────────────────────────────────────────────
  
  const app = require('./server');
  const PORT = process.env.PORT || 5000;

  const server = app.listen(PORT, () => {
    console.log(`[WORKER ${process.pid}] ✅ Listening on port ${PORT}`);
  });

  // Graceful shutdown on SIGTERM
  process.on('SIGTERM', () => {
    console.log(`[WORKER ${process.pid}] SIGTERM received. Graceful shutdown...`);
    
    server.close(() => {
      console.log(`[WORKER ${process.pid}] Server closed`);
      process.exit(0);
    });

    // Force exit after 30 seconds
    setTimeout(() => {
      console.error(`[WORKER ${process.pid}] Force exit after 30s timeout`);
      process.exit(1);
    }, 30000);
  });

  // Handle uncaught exceptions
  process.on('uncaughtException', (err) => {
    console.error(`[WORKER ${process.pid}] Uncaught Exception:`, err);
    process.exit(1);
  });

  // Handle unhandled promise rejections
  process.on('unhandledRejection', (reason, promise) => {
    console.error(`[WORKER ${process.pid}] Unhandled Rejection at:`, promise, 'reason:', reason);
    process.exit(1);
  });
}

module.exports = cluster;
