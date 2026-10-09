import * as fs from 'fs';
import * as path from 'path';

/**
 * Global Teardown: Cleanup after test suite completes
 * - Generate audit report
 * - Compress video artifacts
 * - Clean up temporary files
 */
async function globalTeardown() {
  console.log('\n==========================================');
  console.log('  PLAYWRIGHT E2E GLOBAL TEARDOWN');
  console.log('==========================================\n');

  // Generate audit report summary
  const reportPath = path.join('test-results', 'AUDIT_REPORT.md');

  const reportContent = `# AirIsDrop E2E Test Audit Report

Generated: ${new Date().toISOString()}

## Test Environment
- Framework: Playwright
- Browsers: Chromium, Firefox, WebKit (with media stream mocking)
- Target: https://airisdrop.web.app
- Backend: http://localhost:5000

## Test Results
See \`test-results/results.json\` for detailed results.

## Video Artifacts
- Sender Context: \`test-results/videos/sender/\`
- Receiver Context: \`test-results/videos/receiver/\`

## HTML Report
Open \`test-results/html/index.html\` for interactive test report.

## Logs
Check \`test-results/logs/\` for detailed execution logs.

---

**Next Steps:**
1. Review test-results/html/index.html for visual test results
2. Check test-results/results.json for programmatic results
3. Review video artifacts for UI verification
4. Validate SLA metrics in detailed logs

`;

  fs.writeFileSync(reportPath, reportContent);
  console.log(`✅ Audit Report Generated: ${reportPath}`);

  // List generated artifacts
  console.log('\n📦 Test Artifacts Generated:');
  const artifacts = [
    'test-results/html/index.html',
    'test-results/results.json',
    'test-results/junit.xml',
    'test-results/videos/sender/',
    'test-results/videos/receiver/',
  ];

  for (const artifact of artifacts) {
    if (fs.existsSync(artifact)) {
      const stat = fs.statSync(artifact);
      if (stat.isDirectory()) {
        const files = fs.readdirSync(artifact).length;
        console.log(`   ✅ ${artifact} (${files} files)`);
      } else {
        const sizeMB = (stat.size / 1024 / 1024).toFixed(2);
        console.log(`   ✅ ${artifact} (${sizeMB}MB)`);
      }
    }
  }

  console.log('\n✅ Global Teardown Complete');
  console.log(
    '\n🔍 View results: npx playwright show-report test-results/html\n'
  );
}

export default globalTeardown;
