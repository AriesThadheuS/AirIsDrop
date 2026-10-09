import { chromium } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Global Setup: Initialize test environment before suite execution
 * - Verify backend services are running
 * - Create test directories
 * - Initialize database state (optional)
 */
async function globalSetup() {
  console.log('\n==========================================');
  console.log('  PLAYWRIGHT E2E GLOBAL SETUP');
  console.log('==========================================\n');

  // Create test results directories
  const dirs = [
    'test-results/html',
    'test-results/videos/sender',
    'test-results/videos/receiver',
    'test-results/logs',
  ];

  for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      console.log(`✅ Created directory: ${dir}`);
    }
  }

  // Verify backend services
  const services = [
    { name: 'Express API', url: 'http://localhost:5000/health', timeout: 10000 },
    { name: 'Python Vision', url: 'http://127.0.0.1:8001/health', timeout: 10000 },
    { name: 'Firebase Hosting', url: 'https://airisdrop.web.app', timeout: 15000 },
  ];

  let allServicesHealthy = true;

  for (const service of services) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), service.timeout);

      const response = await fetch(service.url, { signal: controller.signal }).catch(() => null);
      clearTimeout(timeoutId);

      if (response && response.ok) {
        console.log(`✅ ${service.name} - HEALTHY (${response.status})`);
      } else {
        console.log(`⚠️  ${service.name} - UNREACHABLE (Status: ${response?.status || 'No response'})`);
        if (service.name !== 'Python Vision') {
          allServicesHealthy = false;
        }
      }
    } catch (error) {
      console.log(`⚠️  ${service.name} - ERROR: ${(error as Error).message}`);
      if (service.name !== 'Python Vision') {
        allServicesHealthy = false;
      }
    }
  }

  if (!allServicesHealthy) {
    console.log(
      '\n⚠️  WARNING: Some critical services are not healthy. Tests may fail.'
    );
    console.log(
      '   Ensure Express API is running: npm run server:dev'
    );
    console.log(
      '   Ensure Firebase Hosting is accessible: https://airisdrop.web.app'
    );
  }

  console.log('\n✅ Global Setup Complete\n');
  console.log('Starting E2E Test Suite...\n');
}

export default globalSetup;
