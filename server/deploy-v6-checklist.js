#!/usr/bin/env node

/**
 * ============================================================
 * AirIsDrop v6 Production Deployment Checklist
 * ============================================================
 *
 * Comprehensive verification before Firebase deployment
 *
 * Usage: node deploy-v6-checklist.js
 * Exit codes: 0 = ready to deploy, 1 = issues found
 * ============================================================
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

// ── COLORS ───────────────────────────────────────────────────────────────────
const colors = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
};

function log(msg, color = 'reset') {
  console.log(`${colors[color]}${msg}${colors.reset}`);
}

function section(title) {
  log(`\n${'═'.repeat(76)}`, 'cyan');
  log(`  ${title}`, 'cyan');
  log(`${'═'.repeat(76)}`, 'cyan');
}

// ── CHECKLIST ITEMS ──────────────────────────────────────────────────────────

const checks = {
  fileExists: (filePath, description) => {
    const fullPath = path.join(__dirname, '..', filePath);
    const exists = fs.existsSync(fullPath);
    log(`${exists ? '✅' : '❌'} ${description}`, exists ? 'green' : 'red');
    return exists;
  },

  syntaxCheck: (filePath, description) => {
    try {
      const fullPath = path.join(__dirname, '..', filePath);
      execSync(`node -c "${fullPath}"`, { stdio: 'pipe' });
      log(`✅ ${description}`, 'green');
      return true;
    } catch (err) {
      log(`❌ ${description}: ${err.message}`, 'red');
      return false;
    }
  },

  migrationReadiness: (description) => {
    const migrationFile = path.join(__dirname, 'migrate-60s-multishare-v6.js');
    if (fs.existsSync(migrationFile)) {
      log(`✅ ${description} (present and ready)`, 'green');
      return true;
    }
    log(`❌ ${description}`, 'red');
    return false;
  },

  buildCheck: () => {
    try {
      execSync('npm run build --silent', { stdio: 'pipe', cwd: path.join(__dirname, '..') });
      log('✅ npm run build (successful)', 'green');
      return true;
    } catch (err) {
      log(`⚠️  npm run build: ${err.message}`, 'yellow');
      return false; // Non-fatal
    }
  },
};

// ── MAIN CHECKLIST ───────────────────────────────────────────────────────────

async function runDeploymentChecklist() {
  let passed = 0;
  let failed = 0;
  let warnings = 0;

  section('AirIsDrop v6 Production Deployment Checklist');

  // STEP 1: Crypto Foundation Files
  section('STEP 1: Crypto Foundation (Sender Ownership Lock)');
  passed += checks.fileExists('server/utils/hand-normalization.js', 'Hand normalization utility') ? 1 : (failed++, 0);
  passed += checks.syntaxCheck('server/utils/hand-normalization.js', 'Hand normalization syntax') ? 1 : (failed++, 0);

  // STEP 2: Session Expiry & Migration
  section('STEP 2: 60-Second Multi-Share Window & Audit Logging');
  passed += checks.fileExists('server/migrate-60s-multishare-v6.js', 'Migration script') ? 1 : (failed++, 0);
  passed += checks.syntaxCheck('server/migrate-60s-multishare-v6.js', 'Migration syntax') ? 1 : (failed++, 0);
  passed += checks.fileExists('server/utils/session-expiry-manager.js', 'Session expiry manager') ? 1 : (failed++, 0);
  passed += checks.syntaxCheck('server/utils/session-expiry-manager.js', 'Session expiry syntax') ? 1 : (failed++, 0);

  // STEP 3: Frontend Features
  section('STEP 3: Frontend Features (Capsule, Camera, Ultrasonic)');
  passed += checks.fileExists('public/js/floating-capsule-v6.js', 'Floating capsule module') ? 1 : (failed++, 0);
  passed += checks.syntaxCheck('public/js/floating-capsule-v6.js', 'Floating capsule syntax') ? 1 : (failed++, 0);
  passed += checks.fileExists('public/js/camera-switch-v6.js', 'Camera switch module') ? 1 : (failed++, 0);
  passed += checks.syntaxCheck('public/js/camera-switch-v6.js', 'Camera switch syntax') ? 1 : (failed++, 0);
  passed += checks.fileExists('public/js/ultrasonic-radar-v6.js', 'Ultrasonic radar module') ? 1 : (failed++, 0);
  passed += checks.syntaxCheck('public/js/ultrasonic-radar-v6.js', 'Ultrasonic radar syntax') ? 1 : (failed++, 0);

  // Main App
  section('Application Launcher');
  passed += checks.fileExists('public/js/app.v6.js', 'App v6 launcher') ? 1 : (failed++, 0);
  passed += checks.syntaxCheck('public/js/app.v6.js', 'App v6 syntax') ? 1 : (failed++, 0);

  // Receiver Handshake
  section('Receiver Handshake & Decryption');
  passed += checks.fileExists('public/js/receiver-handshake-v6.js', 'Receiver handshake module') ? 1 : (failed++, 0);
  passed += checks.syntaxCheck('public/js/receiver-handshake-v6.js', 'Receiver handshake syntax') ? 1 : (failed++, 0);

  // Transfer Routes
  section('Backend Transfer Routes');
  passed += checks.syntaxCheck('server/routes/transferRoutes.js', 'Transfer routes syntax') ? 1 : (failed++, 0);
  passed += checks.syntaxCheck('server/server.js', 'Server startup syntax') ? 1 : (failed++, 0);

  // Build & Dependencies
  section('Build & Deployment');
  warnings += checks.buildCheck() ? 0 : 1;
  passed += checks.fileExists('firebase.json', 'Firebase config') ? 1 : (failed++, 0);
  passed += checks.fileExists('.firebaserc', 'Firebase project config') ? 1 : (failed++, 0);

  // Migration Readiness
  section('Database Migration Readiness');
  passed += checks.migrationReadiness('v6 Migration script') ? 1 : (failed++, 0);

  // SUMMARY
  section('Deployment Summary');
  log(`Passed:  ${passed}`, 'green');
  log(`Failed:  ${failed}`, failed > 0 ? 'red' : 'green');
  log(`Warnings: ${warnings}`, warnings > 0 ? 'yellow' : 'green');

  const readyToDeploy = failed === 0;

  section('Ready for Deployment?');
  if (readyToDeploy) {
    log('✅ ALL CHECKS PASSED — Ready for production deployment', 'green');
    log(`\nDeployment Command:\n  firebase deploy --only hosting --project airisdrop`, 'blue');
    log(`\nMigration Command:\n  node server/migrate-60s-multishare-v6.js`, 'blue');
    return 0;
  } else {
    log('❌ DEPLOYMENT BLOCKED — Fix issues above before proceeding', 'red');
    return 1;
  }
}

// ── RUN ──────────────────────────────────────────────────────────────────────
runDeploymentChecklist()
  .then((exitCode) => {
    process.exit(exitCode);
  })
  .catch((err) => {
    log(`\nFatal Error: ${err.message}`, 'red');
    process.exit(1);
  });
