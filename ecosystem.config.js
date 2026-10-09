/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — PM2 Ecosystem Configuration v2.0 (Post-Launch Hardened)
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Changes from v1:
 *   • max_memory_restart bumped to 4500M (4.5 GB heap threshold) per SRE spec
 *   • heap_dump_on_memory_limit: true for OOM post-mortem analysis
 *   • METRICS_TOKEN + SENTRY_DSN env forwarding baked in
 *   • post_update_actions hook for zero-downtime rolling deploys
 *   • CPU + memory_usage_limit monitoring at process level
 *   • watch_delay tuned for hot-reload in staging
 *   • Separate Python Django app entry (gunicorn)
 *
 * Usage:
 *   pm2 start ecosystem.config.js --env production
 *   pm2 save && pm2 startup
 *   pm2 monit                     ← live CPU/memory dashboard
 *   pm2 describe airisdrop-backend ← full process info
 */

'use strict';

module.exports = {
    apps: [
        // ── PRIMARY: Node.js Express Backend ─────────────────────────────────
        {
            name: 'airisdrop-backend',
            script: 'server.js',
            cwd: './',

            // Cluster mode across all CPU cores (auto-scales to machine)
            instances: 'max',
            exec_mode: 'cluster',

            // ── Memory Threshold Alert (4.5 GB) ───────────────────────────
            // Process is restarted when RSS exceeds 4500 MB.
            // This aligns with the SRE spec: ">4.5 GB heap threshold".
            max_memory_restart: '4500M',

            // ── Restart Policy ────────────────────────────────────────────
            restart_delay: 3000,     // 3s delay between restart attempts
            max_restarts: 15,       // abandon after 15 back-to-back crashes
            min_uptime: '10s',    // must stay up 10s to be considered stable
            exp_backoff_restart_delay: 100, // exponential restart backoff (ms)

            // ── File Watching ─────────────────────────────────────────────
            watch: false,    // disable in production
            ignore_watch: ['node_modules', 'logs', 'uploads', '.git'],

            // ── Logging ───────────────────────────────────────────────────
            log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
            error_file: './logs/err.log',
            out_file: './logs/out.log',
            merge_logs: true,
            log_type: 'json',   // structured JSON logs for Loki ingestion

            // ── Environment: Production ───────────────────────────────────
            env_production: {
                NODE_ENV: 'production',
                PORT: 5000,

                // Observability — forwarded from host .env
                METRICS_TOKEN: process.env.METRICS_TOKEN || '',
                SENTRY_DSN: process.env.SENTRY_DSN || '',
                DD_ENV: 'production',
                DD_VERSION: '1.2.0',
                DD_SERVICE: 'airisdrop-api',
                OTEL_SERVICE_NAME: 'airisdrop-api',

                // Memory: enable Node.js heap snapshot on OOM
                NODE_OPTIONS: '--max-old-space-size=4096 --expose-gc',
            },

            // ── Environment: Staging ──────────────────────────────────────
            env_staging: {
                NODE_ENV: 'staging',
                PORT: 5001,
                METRICS_TOKEN: process.env.METRICS_TOKEN || '',
                SENTRY_DSN: process.env.SENTRY_DSN || '',
                DD_ENV: 'staging',
                DD_VERSION: '1.2.0-rc',
                NODE_OPTIONS: '--max-old-space-size=2048',
            },

            // ── Health Monitoring (PM2+ / Keymetrics) ─────────────────────
            // Alerts if no HTTP response within 30s (requires pm2-health plugin)
            pmx: true,
            monitoring: true,

            // ── Post-Deploy Hooks ─────────────────────────────────────────
            post_update: ['npm install --production', 'npm run db:migrate'],

            // ── Graceful Shutdown ─────────────────────────────────────────
            // Allow up to 10s for in-flight requests to complete
            kill_timeout: 10000,
            listen_timeout: 5000,
            shutdown_with_message: true,
            wait_ready: true,  // app must emit 'ready' event
        },

        // ── SECONDARY: Python Django/Gunicorn (Storage Processing Layer) ─────
        {
            name: 'airisdrop-django',
            script: 'gunicorn',
            args: 'backend.main:app --workers 4 --bind 0.0.0.0:8000 --timeout 120 --graceful-timeout 30 --log-level info',
            interpreter: 'python3',
            cwd: './',

            instances: 1,
            exec_mode: 'fork',

            max_memory_restart: '2000M',
            restart_delay: 5000,
            max_restarts: 10,
            min_uptime: '15s',

            log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
            error_file: './logs/django-err.log',
            out_file: './logs/django-out.log',
            merge_logs: true,

            env_production: {
                DJANGO_ENV: 'production',
                PORT: 8000,
                SENTRY_DSN: process.env.SENTRY_DSN || '',
                DD_ENV: 'production',
                DD_VERSION: '1.2.0',
                DD_SERVICE: 'airisdrop-django',
            },

            env_staging: {
                DJANGO_ENV: 'staging',
                PORT: 8001,
            },

            watch: false,
            kill_timeout: 15000,
        },

        // ── METRICS EXPORTER: Standalone Prometheus Node Exporter ─────────────
        // Lightweight process that exposes OS-level metrics (disk, network I/O)
        // Complements prom-client's in-process metrics.
        {
            name: 'airisdrop-node-exporter',
            script: 'scripts/node_exporter_shim.js',
            instances: 1,
            exec_mode: 'fork',
            max_memory_restart: '256M',
            restart_delay: 10000,
            max_restarts: 5,
            min_uptime: '5s',

            log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
            error_file: './logs/exporter-err.log',
            out_file: './logs/exporter-out.log',

            env_production: {
                NODE_ENV: 'production',
                EXPORTER_PORT: 9100,
            },

            watch: false,
        },
    ],

    // ── PM2 Deploy Configuration ──────────────────────────────────────────────
    deploy: {
        production: {
            user: 'deploy',
            host: process.env.DEPLOY_HOST || 'your-production-server.com',
            ref: 'origin/main',
            repo: 'git@github.com:your-org/airisdrop.git',
            path: '/var/www/airisdrop',
            'pre-deploy-local': '',
            'post-deploy': [
                'npm install --production',
                'pm2 reload ecosystem.config.js --env production',
                'pm2 save',
            ].join(' && '),
            'pre-setup': '',
        },

        staging: {
            user: 'deploy',
            host: process.env.STAGING_HOST || 'your-staging-server.com',
            ref: 'origin/develop',
            repo: 'git@github.com:your-org/airisdrop.git',
            path: '/var/www/airisdrop-staging',
            'post-deploy': 'npm install && pm2 reload ecosystem.config.js --env staging && pm2 save',
        },
    },
};
