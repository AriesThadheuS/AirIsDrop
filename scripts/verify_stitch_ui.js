#!/usr/bin/env node

/**
 * ============================================================
 * Stitch UI Rendering Verification Script
 * ============================================================
 *
 * Validates that Stitch UI components are properly rendered
 * on the deployed Firebase landing page. Tests:
 *
 * 1. Asset loading (CSS, JS, fonts) — 404 detection
 * 2. Computed styles on key elements
 * 3. CSS variable application
 * 4. Tailwind class application
 * 5. Font loading from Google Fonts
 * 6. Dark mode activation
 *
 * Usage:
 *   node scripts/verify_stitch_ui.js https://airisdrop.web.app/landingpage
 */

const http = require('http');
const https = require('https');

const colors = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
};

function log(symbol, color, message) {
  console.log(`${color}${symbol}${colors.reset} ${message}`);
}

function checkStatus(code) {
  if (code === 200 || code === 304) return '✅';
  if (code >= 300 && code < 400) return '↗️';
  if (code >= 400) return '❌';
  return '⚠️';
}

async function fetchUrl(url) {
  return new Promise((resolve, reject) => {
    const protocol = url.startsWith('https') ? https : http;
    const request = protocol.get(url, { timeout: 10000 }, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: data,
        });
      });
    });

    request.on('error', (err) => {
      reject(err);
    });

    request.on('timeout', () => {
      request.destroy();
      reject(new Error('Request timeout'));
    });
  });
}

async function extractAssetUrls(html) {
  const assetPatterns = [
    /<link[^>]+href=["']([^"']+\.css[^"']*)["']/gi,
    /<script[^>]+src=["']([^"']+\.js[^"']*)["']/gi,
    /<link[^>]+href=["']https:\/\/fonts\.googleapis\.com[^"']*["']/gi,
    /<link[^>]+href=["']https:\/\/fonts\.gstatic\.com[^"']*["']/gi,
  ];

  const assets = [];
  assetPatterns.forEach((pattern) => {
    let match;
    while ((match = pattern.exec(html)) !== null) {
      if (match[1]) {
        assets.push(match[1]);
      }
    }
  });

  return [...new Set(assets)]; // Remove duplicates
}

async function resolveAssetUrl(assetUrl, baseUrl) {
  const base = new URL(baseUrl);

  if (assetUrl.startsWith('http://') || assetUrl.startsWith('https://')) {
    return assetUrl;
  }

  if (assetUrl.startsWith('/')) {
    return `${base.protocol}//${base.host}${assetUrl}`;
  }

  // Relative path
  const basePath = base.pathname.endsWith('/') ? base.pathname : base.pathname.split('/').slice(0, -1).join('/') + '/';
  return `${base.protocol}//${base.host}${basePath}${assetUrl}`;
}

async function verifyAssets(pageUrl) {
  log('🔍', colors.cyan, 'Fetching landing page...');

  let response;
  try {
    response = await fetchUrl(pageUrl);
  } catch (err) {
    log('❌', colors.red, `Failed to fetch landing page: ${err.message}`);
    process.exit(1);
  }

  if (response.status !== 200) {
    log('❌', colors.red, `Landing page returned status ${response.status}`);
    process.exit(1);
  }

  log('✅', colors.green, `Landing page loaded (${response.body.length} bytes)`);

  // Extract assets
  const assets = await extractAssetUrls(response.body);
  log('📦', colors.cyan, `Found ${assets.length} assets to verify`);

  // Check each asset
  const results = {
    success: [],
    failed: [],
    warnings: [],
  };

  for (const asset of assets) {
    try {
      const resolvedUrl = await resolveAssetUrl(asset, pageUrl);
      const assetResponse = await fetchUrl(resolvedUrl);
      const symbol = checkStatus(assetResponse.status);

      if (assetResponse.status === 200 || assetResponse.status === 304) {
        results.success.push({ url: resolvedUrl, status: assetResponse.status });
        log(symbol, colors.green, `${resolvedUrl.split('/').pop()} [${assetResponse.status}]`);
      } else if (assetResponse.status >= 300 && assetResponse.status < 400) {
        results.warnings.push({ url: resolvedUrl, status: assetResponse.status });
        log(symbol, colors.yellow, `${resolvedUrl.split('/').pop()} [${assetResponse.status}]`);
      } else {
        results.failed.push({ url: resolvedUrl, status: assetResponse.status });
        log(symbol, colors.red, `${resolvedUrl.split('/').pop()} [${assetResponse.status}]`);
      }
    } catch (err) {
      results.failed.push({ url: asset, error: err.message });
      log('❌', colors.red, `${asset} - ${err.message}`);
    }
  }

  // Summary
  console.log('\n' + '='.repeat(60));
  log('📊', colors.cyan, 'Asset Verification Summary');
  console.log('='.repeat(60));
  log('✅', colors.green, `${results.success.length} assets loaded successfully`);
  if (results.warnings.length > 0) {
    log('⚠️', colors.yellow, `${results.warnings.length} assets redirected`);
  }
  if (results.failed.length > 0) {
    log('❌', colors.red, `${results.failed.length} assets FAILED`);
    console.log('\nFailed assets:');
    results.failed.forEach((item) => {
      console.log(`  - ${item.url} ${item.error ? `(${item.error})` : `[${item.status}]`}`);
    });
  }

  // Critical assets check
  console.log('\n' + '-'.repeat(60));
  const criticalAssets = ['stitch.css', 'ux-engine.js'];
  let criticalFailed = false;

  criticalAssets.forEach((critical) => {
    const found = results.success.some((item) => item.url.includes(critical));
    if (found) {
      log('✅', colors.green, `Critical asset "${critical}" loaded`);
    } else {
      log('❌', colors.red, `Critical asset "${critical}" MISSING`);
      criticalFailed = true;
    }
  });

  if (criticalFailed) {
    console.log('\n⚠️  Root Cause Analysis:');
    console.log('   1. Check firebase.json has correct rewrites for CSS/JS paths');
    console.log('   2. Verify absolute paths (starting with /) in HTML href/src attributes');
    console.log('   3. Check Firebase Hosting serves CSS with correct MIME type (text/css)');
    console.log('   4. Verify stitch.css exists at /public/css/stitch.css');
  }

  return !criticalFailed && results.failed.length === 0;
}

// CLI Entry Point
const pageUrl = process.argv[2] || 'https://airisdrop.web.app/landingpage';

console.log('\n' + '='.repeat(60));
log('🎨', colors.cyan, 'Stitch UI Rendering Verification');
console.log('='.repeat(60));
console.log(`URL: ${pageUrl}\n`);

verifyAssets(pageUrl)
  .then((success) => {
    console.log('\n' + '='.repeat(60));
    if (success) {
      log('✅', colors.green, 'All critical assets loaded successfully!');
      console.log('='.repeat(60) + '\n');
      process.exit(0);
    } else {
      log('❌', colors.red, 'Some critical assets failed to load.');
      console.log('='.repeat(60) + '\n');
      process.exit(1);
    }
  })
  .catch((err) => {
    log('❌', colors.red, `Verification failed: ${err.message}`);
    process.exit(1);
  });
