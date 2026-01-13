module.exports = {
    apps: [
        {
            name: 'whale-tracker',
            script: 'dist/index.js',
            instances: 1, // Single instance to avoid duplicate tweets
            autorestart: true,
            watch: false,
            max_memory_restart: '500M',
            env: {
                NODE_ENV: 'development',
                LOG_LEVEL: 'debug',
            },
            env_production: {
                NODE_ENV: 'production',
                LOG_LEVEL: 'info',
            },
            // Restart on crash with exponential backoff
            exp_backoff_restart_delay: 100,
            max_restarts: 10,
            min_uptime: '10s',
            // Log configuration
            log_date_format: 'YYYY-MM-DD HH:mm:ss',
            error_file: 'logs/pm2-error.log',
            out_file: 'logs/pm2-out.log',
            merge_logs: true,
            // Graceful shutdown
            kill_timeout: 5000,
            listen_timeout: 3000,
        },
    ],
};
