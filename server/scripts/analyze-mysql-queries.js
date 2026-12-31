#!/usr/bin/env node

/**
 * ============================================================
 * AirIsDrop — analyze-mysql-queries.js
 * Find all MySQL query patterns in route files and suggest PostgreSQL conversions
 * ============================================================
 * Usage: node server/scripts/analyze-mysql-queries.js
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROUTES_DIR = path.join(__dirname, '..', 'routes');
const SERVICES_DIR = path.join(__dirname, '..', 'services');

// Patterns to search for
const PATTERNS = [
  { name: 'pool.query with ?', regex: /pool\.query\s*\(\s*['"`](.{0,100}\?)/g },
  { name: 'db.query with ?', regex: /db\.query\s*\(\s*['"`](.{0,100}\?)/g },
  { name: 'ON DUPLICATE KEY', regex: /ON\s+DUPLICATE\s+KEY\s+UPDATE/gi },
  { name: 'AUTO_INCREMENT', regex: /AUTO_INCREMENT/gi },
  { name: 'VALUES(...)', regex: /VALUES\s*\([^)]*\)/gi },
  { name: 'CALL stored_proc', regex: /pool\.query\s*\(\s*['"`]CALL\s+(\w+)/gi },
];

function scanFile(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const findings = {};

  PATTERNS.forEach(({ name, regex }) => {
    const matches = [...content.matchAll(regex)];
    if (matches.length > 0) {
      if (!findings[name]) findings[name] = [];
      matches.forEach(match => {
        findings[name].push({
          line: content.substring(0, match.index).split('\n').length,
          match: match[0].substring(0, 100),
        });
      });
    }
  });

  return findings;
}

function scanDirectory(dir) {
  const results = {};
  
  if (!fs.existsSync(dir)) {
    console.warn(`Warning: Directory not found: ${dir}`);
    return results;
  }

  const files = fs.readdirSync(dir).filter(f => f.endsWith('.js'));
  
  files.forEach(file => {
    const filePath = path.join(dir, file);
    const findings = scanFile(filePath);
    if (Object.keys(findings).length > 0) {
      results[file] = findings;
    }
  });

  return results;
}

console.log('🔍 Analyzing MySQL query patterns in AirIsDrop backend...\n');

const routeFindings = scanDirectory(ROUTES_DIR);
const serviceFindings = scanDirectory(SERVICES_DIR);

console.log('═════════════════════════════════════════════════════════');
console.log('📋 ROUTE FILES (' + Object.keys(routeFindings).length + ' files with patterns)');
console.log('═════════════════════════════════════════════════════════\n');

Object.entries(routeFindings).forEach(([file, findings]) => {
  console.log(`\n📄 ${file}`);
  Object.entries(findings).forEach(([pattern, matches]) => {
    console.log(`  ⚠️  ${pattern}: ${matches.length} occurrence(s)`);
    matches.slice(0, 2).forEach(m => {
      console.log(`      Line ${m.line}: ${m.match}`);
    });
    if (matches.length > 2) {
      console.log(`      ... and ${matches.length - 2} more`);
    }
  });
});

console.log('\n═════════════════════════════════════════════════════════');
console.log('📋 SERVICE FILES (' + Object.keys(serviceFindings).length + ' files with patterns)');
console.log('═════════════════════════════════════════════════════════\n');

Object.entries(serviceFindings).forEach(([file, findings]) => {
  console.log(`\n📄 ${file}`);
  Object.entries(findings).forEach(([pattern, matches]) => {
    console.log(`  ⚠️  ${pattern}: ${matches.length} occurrence(s)`);
    matches.slice(0, 2).forEach(m => {
      console.log(`      Line ${m.line}: ${m.match}`);
    });
    if (matches.length > 2) {
      console.log(`      ... and ${matches.length - 2} more`);
    }
  });
});

// Summary
const totalRoutePatterns = Object.values(routeFindings).reduce(
  (sum, f) => sum + Object.values(f).reduce((s, m) => s + m.length, 0), 0
);
const totalServicePatterns = Object.values(serviceFindings).reduce(
  (sum, f) => sum + Object.values(f).reduce((s, m) => s + m.length, 0), 0
);

console.log('\n═════════════════════════════════════════════════════════');
console.log('📊 SUMMARY');
console.log('═════════════════════════════════════════════════════════');
console.log(`Routes with patterns:    ${Object.keys(routeFindings).length}`);
console.log(`Services with patterns:  ${Object.keys(serviceFindings).length}`);
console.log(`Total pattern matches:   ${totalRoutePatterns + totalServicePatterns}`);
console.log(`  - In routes:  ${totalRoutePatterns}`);
console.log(`  - In services: ${totalServicePatterns}`);

console.log('\n✅ CONVERSION STEPS:');
console.log('1. For each file above, replace pool.query() → db.query()');
console.log('2. Convert ? → $1, $2, ... (1-indexed)');
console.log('3. Convert ON DUPLICATE KEY UPDATE → ON CONFLICT ... DO UPDATE');
console.log('4. Convert AUTO_INCREMENT → SERIAL');
console.log('5. Import db-postgres instead of mysql pool');

console.log('\n📖 Reference: docs/POSTGRES_QUERY_CONVERSION.md');
console.log('═════════════════════════════════════════════════════════\n');
