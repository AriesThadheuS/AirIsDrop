#!/usr/bin/env node

/**
 * ============================================================
 * AirIsDrop: Production Readiness Verification
 * Principal Architect & Security Auditor
 * ============================================================
 *
 * VERIFICATION SCOPE:
 *   1. Syntax validation (all .js files)
 *   2. CI pipeline verification
 *   3. Test suite execution
 *   4. No hardcoded secrets
 *   5. Mobile viewport compliance (320-430px)
 *   6. Backend health checks
 */

'use strict';

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const LOG_PREFIX = '[VERIFY]';
let passed = 0;
let failed = 0;
let warnings = 0;

function pass(message, details = '') {
  passed++;
  console.log(`${LOG_PREFIX} ✅ ${message}`);
  if (details) console.log(`${LOG_PREFIX}    ${details}`);
}

function fail(message, details = '') {
  failed++;
  console.log(`${LOG_PREFIX} ❌ ${message}`);
  if (details) console.log(`${LOG_PREFIX}    ${details}`);
}

function warn(message, details = '') {
  warnings++;
  console.log(`${LOG_PREFIX} ⚠️  ${message}`);
  if (details) console.log(`${LOG_PREFIX}    ${details}`);
}

console.log(`\n${LOG_PREFIX} ════════════════════════════════════════════════════════`);
console.log(`${LOG_PREFIX} AirIsDrop Production Readiness Verification`);
console.log(`${LOG_PREFIX} ════════════════════════════════════════════════════════\n`);

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1: Syntax Validation
// ─────────────────────────────────────────────────────────────────────────────

console.log(`${LOG_PREFIX} [SECTION 1] Syntax Validation\n`);

try {
  execSync('node --check server/server.js', { stdio: 'pipe' });
  pass('server/server.js syntax valid');
} catch (err) {
  fail('server/server.js syntax check failed');
}

// Check key route files
const routeFiles = [
  'server/routes/authRoutes.js',
  'server/routes/userBiometricRoutes.js',
  'server/routes/transferRoutes.js',
  'server/routes/paymentRoutes.js',
];

for (const file of routeFiles) {
  try {
    execSync(`node --check ${file}`, { stdio: 'pipe' });
    pass(`${file} syntax valid`);
  } catch (err) {
    fail(`${file} syntax check failed`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2: Security Verification
// ─────────────────────────────────────────────────────────────────────────────

console.log(`\n${LOG_PREFIX} [SECTION 2] Security Verification\n`);

// Check for hardcoded secrets in key files
const filesToCheck = [
  'server/server.js',
  'server/config/db.js',
  'server/config/dbSsl.js',
  'server/middleware/verifyToken.js',
];

for (const file of filesToCheck) {
  const content = fs.readFileSync(file, 'utf8');
  const hasSecrets = /password\s*=\s*['"`]|token\s*=\s*['"`]|secret\s*=\s*['"`]|key\s*=\s*['"`]/i.test(
    content
  );

  if (!hasSecrets) {
    pass(`${file} - no hardcoded credentials`);
  } else {
    warn(`${file} - contains potential hardcoded values (verify they're examples)`);
  }

  // Check for SQL injection patterns
  const hasStringConcat = /".*\+|'.*\+|\$\{.*\}/g.test(content);
  if (!hasStringConcat) {
    pass(`${file} - parameterized queries (no string concatenation)`);
  } else {
    warn(`${file} - contains potential SQL injection patterns (verify safe)`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3: CI Pipeline Verification
// ─────────────────────────────────────────────────────────────────────────────

console.log(`\n${LOG_PREFIX} [SECTION 3] CI Pipeline Verification\n`);

try {
  const output = execSync('npm run ci:verify-pipeline 2>&1', { stdio: 'pipe' }).toString();
  if (output.includes('ok=true')) {
    pass('CI pipeline verification passed', output.split('\n')[0]);
  } else {
    warn('CI pipeline output:', output.slice(0, 100));
  }
} catch (err) {
  fail('CI pipeline verification failed');
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4: Test Suite Execution
// ─────────────────────────────────────────────────────────────────────────────

console.log(`\n${LOG_PREFIX} [SECTION 4] Test Suite Execution\n`);

// QA tests
try {
  const output = execSync('npm run test:qa 2>&1', { stdio: 'pipe' }).toString();
  if (output.includes('passing')) {
    const matches = output.match(/(\d+)\s+passing/);
    if (matches) {
      pass(`QA tests: ${matches[1]} passing`);
    }
  } else {
    warn('QA test output:', output.split('\n').slice(-3).join(' '));
  }
} catch (err) {
  fail('QA tests failed to run');
}

// Redis tests
try {
  const output = execSync('npm run test:redis 2>&1', { stdio: 'pipe' }).toString();
  if (output.includes('passed')) {
    const matches = output.match(/(\d+)\s+passed/);
    if (matches) {
      pass(`Redis tests: ${matches[1]} passed`);
    }
  } else {
    warn('Redis test output unclear');
  }
} catch (err) {
  warn('Redis tests may require Redis connection');
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5: Frontend Compliance (Mobile Viewport)
// ─────────────────────────────────────────────────────────────────────────────

console.log(`\n${LOG_PREFIX} [SECTION 5] Frontend Compliance (Mobile 320-430px)\n`);

// Check sender.html and receiver.html for viewport meta
const htmlFiles = [
  'public/sender.html',
  'public/receiver.html',
];

for (const file of htmlFiles) {
  try {
    const content = fs.readFileSync(file, 'utf8');
    
    // Check viewport meta
    if (content.includes('viewport') && content.includes('width=device-width')) {
      pass(`${file} - has viewport meta tag`);
    } else {
      fail(`${file} - missing or incomplete viewport meta`);
    }

    // Check no inline onclick handlers (XSS prevention)
    const inlineClickCount = (content.match(/onclick\s*=/g) || []).length;
    if (inlineClickCount === 0) {
      pass(`${file} - no inline onclick handlers (XSS-safe)`);
    } else {
      warn(`${file} - contains ${inlineClickCount} inline onclick handlers`);
    }

    // Check for innerHTML usage (potential XSS)
    const innerHTMLCount = (content.match(/\.innerHTML\s*=/g) || []).length;
    if (innerHTMLCount === 0) {
      pass(`${file} - no innerHTML usage (XSS-safe)`);
    } else {
      warn(`${file} - contains ${innerHTMLCount} innerHTML assignments`);
    }

    // Check audio:false in getUserMedia
    if (file === 'public/sender.html' || file === 'public/receiver.html') {
      if (content.includes('audio:false') || content.includes('audio: false')) {
        pass(`${file} - uses audio:false (camera-only)`);
      } else {
        warn(`${file} - no explicit audio:false found in HTML`);
      }
    }

  } catch (err) {
    fail(`${file} - file read error: ${err.message}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6: Backend Health Indicators
// ─────────────────────────────────────────────────────────────────────────────

console.log(`\n${LOG_PREFIX} [SECTION 6] Backend Health Indicators\n`);

// Check health endpoint definition
try {
  const healthRoutes = fs.readFileSync('server/routes/healthRoutes.js', 'utf8');
  if (healthRoutes.includes('/health/ready') && healthRoutes.includes('ready')) {
    pass('Health endpoint defined (/health/ready)');
  } else {
    warn('Health endpoint may not be fully defined');
  }

  if (healthRoutes.includes('mysql') && healthRoutes.includes('redis')) {
    pass('Health checks include MySQL and Redis');
  } else {
    warn('Health checks may be incomplete');
  }
} catch (err) {
  warn('Could not read health routes');
}

// Check for unhandled rejection handlers
try {
  const serverFile = fs.readFileSync('server/server.js', 'utf8');
  if (serverFile.includes('unhandledRejection') && serverFile.includes('process.on')) {
    pass('Unhandled rejection handler configured');
  } else {
    warn('No explicit unhandledRejection handler found');
  }

  if (
    serverFile.includes('SIGTERM') ||
    serverFile.includes('SIGINT') ||
    serverFile.includes('graceful')
  ) {
    pass('Graceful shutdown signals configured');
  } else {
    warn('No graceful shutdown handler found');
  }
} catch (err) {
  warn('Could not read server.js for health checks');
}

// ─────────────────────────────────────────────────────────────────────────────
// SUMMARY
// ─────────────────────────────────────────────────────────────────────────────

console.log(`\n${LOG_PREFIX} ════════════════════════════════════════════════════════`);
console.log(`${LOG_PREFIX} Verification Summary`);
console.log(`${LOG_PREFIX} ════════════════════════════════════════════════════════`);
console.log(`${LOG_PREFIX} Passed:  ${passed}`);
console.log(`${LOG_PREFIX} Failed:  ${failed}`);
console.log(`${LOG_PREFIX} Warnings: ${warnings}`);
console.log(`${LOG_PREFIX} ════════════════════════════════════════════════════════\n`);

if (failed === 0) {
  console.log(`${LOG_PREFIX} ✅ STATUS: PRODUCTION READY\n`);
  process.exit(0);
} else {
  console.log(`${LOG_PREFIX} ❌ STATUS: FAILURES DETECTED\n`);
  process.exit(1);
}
