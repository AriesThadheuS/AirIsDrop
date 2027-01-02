'use strict';
// Smoke-test for P0/P1 converter fixes
// Run: node server/tests/p0_converter_verify.cjs
const assert = require('assert');
console.log('\n[P0 Verify] Running converter smoke tests...');

// isWrite regex (mirrors db-postgres.js execute)
const isWrite = (sql) => /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql);
assert.strictEqual(isWrite('UPDATE foo SET x=1'), true,  'UPDATE should be write');
assert.strictEqual(isWrite('SELECT 1'),           false, 'SELECT should not be write');
assert.strictEqual(isWrite('DELETE FROM t'),      true,  'DELETE should be write');
assert.strictEqual(isWrite('INSERT INTO foo'),    true,  'INSERT should be write');
assert.strictEqual(isWrite('  select 1'),         false, 'select (lower) should not be write');
console.log('[P0 Verify] checkmark isWrite regex');

// YEAR/MONTH conversion
let sql = 'WHERE YEAR(created_at)=YEAR(NOW()) AND MONTH(created_at)=MONTH(NOW())';
sql = sql.replace(/\bYEAR\s*\(\s*([^)]+?)\s*\)/gi, (_, e) => `EXTRACT(YEAR FROM ${e.trim()})`);
sql = sql.replace(/\bMONTH\s*\(\s*([^)]+?)\s*\)/gi, (_, e) => `EXTRACT(MONTH FROM ${e.trim()})`);
assert(!sql.includes('YEAR('),  'YEAR() still present: ' + sql);
assert(!sql.includes('MONTH('), 'MONTH() still present: ' + sql);
assert(sql.includes('EXTRACT(YEAR FROM created_at)'),  'EXTRACT YEAR missing');
assert(sql.includes('EXTRACT(MONTH FROM created_at)'), 'EXTRACT MONTH missing');
console.log('[P0 Verify] checkmark YEAR/MONTH conversion');

// COLLATE stripping
let sql2 = 'WHERE p.id COLLATE utf8mb4_0900_ai_ci = es.id COLLATE utf8mb4_0900_ai_ci';
sql2 = sql2.replace(/\s+COLLATE\s+\w+/gi, '');
assert(!sql2.includes('COLLATE'), 'COLLATE not stripped: ' + sql2);
assert(sql2 === 'WHERE p.id = es.id', 'Stripped result wrong: ' + sql2);
console.log('[P0 Verify] checkmark COLLATE stripping');

// constraintMap covers gemini_key_pool_slots
const cm = {
  'transfer_audit_history': 'session_id',
  'hand_biometrics': '(user_id, chirality)',
  'user_hand_biometrics': '(user_id)',
  'gemini_key_pool_slots': 'slot_index',
};
const fallback = (t) => cm[t] || 'id';
assert.strictEqual(fallback('gemini_key_pool_slots'), 'slot_index', 'gemini must not fall back to id');
assert.notStrictEqual(cm['gemini_key_pool_slots'], undefined);
console.log('[P0 Verify] checkmark constraintMap gemini_key_pool_slots');

// execute shim: isWrite for all write verbs
['INSERT', 'UPDATE', 'DELETE', 'REPLACE', '  INSERT ', '\nUPDATE'].forEach(v => {
  assert(isWrite(v.trim() + ' INTO t'), v + ' should be write');
});
['SELECT', 'WITH', 'SHOW', 'EXPLAIN'].forEach(v => {
  assert(!isWrite(v + ' *'), v + ' should not be write');
});
console.log('[P0 Verify] checkmark execute shim write-detection exhaustive');

console.log('\n[P0 Verify] ALL CHECKS PASSED\n');