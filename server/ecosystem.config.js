'use strict';

/**
 * PM2 Ecosystem Config — AirIsDrop Backend
 *
 * Usage:
 *   pm2 start ecosystem.config.js          # start
 *   pm2 restart ecosystem.config.js        # restart
 *   pm2 reload ecosystem.config.js         # zero-downtime reload
 *   pm2 stop airisdrop-server              # stop
 *   pm2 save                               # persist across reboots
 *   pm2 startup                            # install startup hook
 */

const path = require('path');

module.exports = {
  apps: [
    {
      name:        'airisdrop-server',
      script:      './server.js',
      cwd:         path.resolve(__dirname),         // always run from server/
      instances:   1,
      exec_mode:   'fork',                           // use 'cluster' for multi-core
      watch:       false,                            // never watch in production
      autorestart: true,
      max_restarts: 5,
      restart_delay: 2000,                           // 2s between restarts
      min_uptime:   '5s',                            // must stay up 5s to count as healthy
      env: {
        NODE_ENV:    'production',
        PORT:        '3000',
        DB_HOST:     '127.0.0.1',
        DB_PORT:     '3306',
        DB_USER:     'airisdrop_app',
        DB_PASSWORD: 'AirIsDropApp2026_qAFnkW6R7b5gU6iy',
        DB_NAME:     'airisdrop',
        JWT_SECRET:  '99878149e570c43a92036eaa17671b83dffa666cf64fd9966774dc77cd913c50',
        JWT_EXPIRES: '1h',
        CORS_ORIGIN: 'https://airisdrop.web.app,https://airdrop-e819e.web.app',
      },
      error_file:   'logs/pm2-error.log',
      out_file:     'logs/pm2-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs:   true,
    },
  ],
};
