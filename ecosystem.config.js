/**
 * PM2 Ecosystem Configuration — AirIsDrop Backend
 * Usage:
 *   pm2 start ecosystem.config.js
 *   pm2 save
 *   pm2 startup
 */
module.exports = {
    apps: [
        {
            name: 'airisdrop-backend',
            script: 'server.js',
            instances: 'max',           // Cluster mode across all CPU cores
            exec_mode: 'cluster',
            watch: false,
            max_memory_restart: '1500M',
            restart_delay: 3000,
            max_restarts: 15,
            min_uptime: '10s',
            env: {
                NODE_ENV: 'production',
                PORT: 5000,
            },
            log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
            error_file: './logs/err.log',
            out_file: './logs/out.log',
            merge_logs: true,
        },
    ],
};
