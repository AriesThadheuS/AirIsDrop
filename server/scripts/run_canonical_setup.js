'use strict';
// Runs sql/setup_canonical.sql against the local database using server/.env credentials
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
var { execSync } = require('child_process');
var e = process.env;
var cmd = 'mysql -h ' + (e.DB_HOST||'127.0.0.1') + ' -P ' + (e.DB_PORT||'3306') +
  ' -u ' + e.DB_USER + ' -p' + e.DB_PASSWORD + ' ' + e.DB_NAME +
  ' < sql/setup_canonical.sql';
console.log('[db:setup] Running canonical schema setup...');
try { execSync(cmd, { stdio: 'inherit', cwd: require('path').join(__dirname, '..', '..') }); console.log('[db:setup] Done'); }
catch(err) { console.error('[db:setup] Failed:', err.message); process.exit(1); }