# Phase 2: Code Conversion - MySQL to PostgreSQL SQL

**Duration:** 10-14 hours  
**Status:** Detailed execution plan provided  
**Effort:** 150+ SQL patterns to convert

---

## Overview

This phase converts all application code from MySQL-specific SQL to PostgreSQL-compatible SQL. The conversion is mechanical (find-and-replace) but requires verification to ensure parameter order is correct.

---

## Priority 1: CRITICAL FILES (8-10 hours)

### File 1: server/routes/transferRoutes.js (5-6 hours)

**Queries:** 68 total  
**Main Issues:**
- 68× `?` placeholder → `$1, $2, ...`
- 1× `ON DUPLICATE KEY UPDATE`
- 3× `DATE_ADD(NOW(), ...)`
- 5× `TIMESTAMPDIFF(...)`

**Approach:**

1. **Backup file first**
   ```bash
   cp server/routes/transferRoutes.js server/routes/transferRoutes.js.backup
   ```

2. **Identify all pool.execute/query calls**
   ```bash
   grep -n "pool\.execute\|pool\.query\|connection\.execute\|connection\.query" \
     server/routes/transferRoutes.js | head -20
   ```

3. **Convert pattern by pattern**

#### Pattern 1: Question Mark Placeholders (68 instances)

**Example locations:**
- Line 943: `pool.execute('INSERT INTO transfer_audit_history ... WHERE session_id = ? AND transfer_status = ?', [...])`
- Line 1200: `pool.query('SELECT * FROM encrypted_sessions WHERE session_id = ? AND status = ?', [...])`

**Conversion Process:**

```javascript
// BEFORE:
await pool.execute(
  'SELECT * FROM transfer_audit_history WHERE session_id = ? AND status = ?',
  [sessionId, 'COMPLETED']
);

// AFTER:
await pool.execute(
  'SELECT * FROM transfer_audit_history WHERE session_id = $1 AND status = $2',
  [sessionId, 'COMPLETED']
);
```

**Automated approach (sed/PowerShell):**

```bash
# Manual review recommended, but here's the pattern:
# 1. Count ? in query
# 2. Number them $1, $2, ... in parameter order
# 3. VERIFY parameter order matches query

# PowerShell example:
# Replace first ? with $1
(Get-Content file.js) -replace '\?', '`$1' | Set-Content file.js

# Note: This is TOO SIMPLE - need to verify each manually
```

**Better approach: Manual line-by-line**

For each `pool.execute(` or `pool.query(` call:

1. Count number of `?` in SQL string
2. Replace `?` → `$1`, `$2`, `$3`, ... in order
3. Verify parameter array matches

**Lines to convert:**
```
Lines: 943, 1021, 1055, 1200, 1300, 1400, ...
(68 total - too many to list individually)

Use this grep command to find them all:
grep -n "pool\.execute\|pool\.query" server/routes/transferRoutes.js
```

#### Pattern 2: ON DUPLICATE KEY UPDATE (1 instance)

**Location:** Line 943 (approximately)

```javascript
// BEFORE:
INSERT INTO transfer_audit_history (session_id, sender_id, transfer_status)
VALUES (?, ?, 'COMPLETED')
ON DUPLICATE KEY UPDATE
  sender_id = VALUES(sender_id),
  transfer_status = VALUES(transfer_status)

// AFTER:
INSERT INTO transfer_audit_history (session_id, sender_id, transfer_status)
VALUES ($1, $2, 'COMPLETED')
ON CONFLICT (session_id) DO UPDATE SET
  sender_id = EXCLUDED.sender_id,
  transfer_status = EXCLUDED.transfer_status
```

**Conversion steps:**
1. Find `ON DUPLICATE KEY UPDATE`
2. Replace with `ON CONFLICT (session_id) DO UPDATE SET`
3. Replace `VALUES(col)` with `EXCLUDED.col`

#### Pattern 3: DATE_ADD (1 instance)

**Location:** Line 1526 (approximately)

```javascript
// BEFORE:
pro_window_expires_at = DATE_ADD(NOW(), INTERVAL 60 SECOND)

// AFTER:
pro_window_expires_at = (CURRENT_TIMESTAMP + INTERVAL '60 seconds')
```

#### Pattern 4: TIMESTAMPDIFF (5+ instances)

**Locations:** Scattered throughout file

```javascript
// BEFORE:
TIMESTAMPDIFF(SECOND, session.initiated_at, NOW()) > 60

// AFTER:
EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - session.initiated_at)) > 60
```

**Conversion formula:**
```
TIMESTAMPDIFF(SECOND, col1, col2) → EXTRACT(EPOCH FROM (col2 - col1))
TIMESTAMPDIFF(MINUTE, col1, col2) → EXTRACT(EPOCH FROM (col2 - col1)) / 60
TIMESTAMPDIFF(HOUR, col1, col2) → EXTRACT(EPOCH FROM (col2 - col1)) / 3600
```

---

### File 2: server/utils/session-expiry-manager.js (1-2 hours)

**Queries:** 10 total  
**Main Issues:**
- 10× `?` placeholder → `$1, $2, ...`
- 2× `DELETE...LIMIT` (need subquery pattern)
- 3× `DATE_SUB(NOW(), ...)`

**Key Locations:**
- Line 206: `pool.execute()` with DATE_SUB
- Line 257: `pool.execute()` with ? placeholder
- Line 273: `pool.execute()` with ? placeholder
- Line 277: `pool.execute()` with ? placeholder
- Line 299: `DELETE ... LIMIT` pattern

**DELETE...LIMIT Conversion:**

```javascript
// BEFORE:
DELETE FROM transfer_audit_history 
WHERE transferred_at < DATE_SUB(NOW(), INTERVAL 30 DAY)
LIMIT 100

// AFTER:
DELETE FROM transfer_audit_history 
WHERE id IN (
  SELECT id FROM transfer_audit_history
  WHERE transferred_at < (CURRENT_TIMESTAMP - INTERVAL '30 days')
  LIMIT 100
)
```

**DATE_SUB Conversion:**

```javascript
// BEFORE:
WHERE initiated_at < DATE_SUB(NOW(), INTERVAL ? SECOND)

// AFTER:
WHERE initiated_at < (CURRENT_TIMESTAMP - (INTERVAL '1 second' * $1))
```

---

### File 3: server/routes/adminRoutes.js (2 hours)

**Queries:** 24 total  
**Main Issues:**
- 24× `?` placeholder
- 2× DATE_ADD/DATE_SUB
- Mostly straightforward replacements

**Approach:** Same as transferRoutes.js
1. Find all `pool.execute()` calls
2. Count and number the `?` placeholders
3. Verify parameter order

---

## Priority 2: HIGH FILES (2-3 hours)

### File 4: server/services/geminiKeyPool.js (1 hour)

**Queries:** 5 total  
**Main Issues:**
- 5× `?` placeholder
- 1× `ON DUPLICATE KEY UPDATE`
- 1× `TIMESTAMPDIFF`

**Key Locations:**
- Line 244: ON DUPLICATE KEY UPDATE for slot management
- Lines with `?` for pool operations

**Specific Conversion:**

```javascript
// BEFORE (line 244):
INSERT INTO gemini_key_pool_slots (slot_index, state, updated_at)
VALUES (?, ?, NOW())
ON DUPLICATE KEY UPDATE
  state = VALUES(state),
  updated_at = NOW()

// AFTER:
INSERT INTO gemini_key_pool_slots (slot_index, state, updated_at)
VALUES ($1, $2, CURRENT_TIMESTAMP)
ON CONFLICT (slot_index) DO UPDATE SET
  state = EXCLUDED.state,
  updated_at = CURRENT_TIMESTAMP
```

---

### File 5: server/config/db-postgres.js (1-2 hours)

**What:** Enhance SQL converter to handle all patterns

**Current Implementation:** Already handles placeholders and DATE_SUB/DATE_ADD

**What Needs Addition:**

```javascript
// Add TIMESTAMPDIFF conversion
function convertMySqlSyntax(sql) {
  // ... existing conversions ...
  
  // Add TIMESTAMPDIFF → EXTRACT(EPOCH FROM ...)
  converted = converted.replace(
    /TIMESTAMPDIFF\s*\(\s*SECOND\s*,\s*([^,]+)\s*,\s*([^)]+)\s*\)/gi,
    'EXTRACT(EPOCH FROM ($2 - $1))'
  );
  
  converted = converted.replace(
    /TIMESTAMPDIFF\s*\(\s*MINUTE\s*,\s*([^,]+)\s*,\s*([^)]+)\s*\)/gi,
    'EXTRACT(EPOCH FROM ($2 - $1)) / 60'
  );
  
  // Add DELETE...LIMIT detection (warning, needs manual fix)
  if (sql.includes('DELETE') && sql.includes('LIMIT')) {
    console.warn('[db-postgres] DELETE...LIMIT detected, may need manual subquery conversion');
  }
  
  return converted;
}
```

---

## Priority 3: MEDIUM FILES (0.5 hour)

### File 6: server/routes/authRoutes.js (0.25 hour)

**Queries:** 1 total  
**Issue:** Single `?` placeholder

```javascript
// BEFORE:
pool.execute('SELECT * FROM users WHERE firebase_uid = ?', [uid])

// AFTER:
pool.execute('SELECT * FROM users WHERE firebase_uid = $1', [uid])
```

---

## Conversion Checklist

### Pre-Conversion

- [ ] All 5 files backed up
- [ ] Latest code committed to main
- [ ] Team notified (Phase 2 in progress)
- [ ] Fresh checkout of code from main branch

### Conversion Process

For each file:

- [ ] **transferRoutes.js**
  - [ ] All 68 `?` → `$1, $2, ...` converted
  - [ ] 1 ON DUPLICATE KEY UPDATE converted
  - [ ] 3 DATE_ADD conversions done
  - [ ] 5 TIMESTAMPDIFF conversions done
  - [ ] Node --check passes
  - [ ] No new errors in IDE

- [ ] **session-expiry-manager.js**
  - [ ] 10 `?` converted
  - [ ] 2 DELETE...LIMIT converted to subqueries
  - [ ] 3 DATE_SUB conversions done
  - [ ] Node --check passes

- [ ] **adminRoutes.js**
  - [ ] 24 `?` converted
  - [ ] 2 DATE_ADD/DATE_SUB conversions done
  - [ ] Node --check passes

- [ ] **geminiKeyPool.js**
  - [ ] 5 `?` converted
  - [ ] 1 ON DUPLICATE KEY UPDATE converted
  - [ ] Node --check passes

- [ ] **db-postgres.js**
  - [ ] TIMESTAMPDIFF conversion added
  - [ ] DELETE...LIMIT warning added
  - [ ] All existing conversions still work
  - [ ] Node --check passes

### Post-Conversion

- [ ] All files syntax checked (`node --check`)
- [ ] No `?` placeholders remain (except in comments)
- [ ] All 150+ patterns converted
- [ ] Code committed locally
- [ ] Ready for Phase 3 (testing)

---

## Verification Commands

### Before Phase 2

```bash
# Count MySQL patterns
grep -r "\.execute.*?" server/routes server/utils server/services | wc -l
# Expected: ~100+

grep -r "ON DUPLICATE KEY" server/ | wc -l
# Expected: 3

grep -r "DELETE.*LIMIT" server/ | wc -l
# Expected: 2

grep -r "TIMESTAMPDIFF" server/ | wc -l
# Expected: 10+

grep -r "DATE_SUB\|DATE_ADD" server/ | wc -l
# Expected: 20+
```

### After Phase 2

```bash
# Count should be 0 for all (conversion complete)
grep -r "\.execute.*?" server/routes server/utils server/services | wc -l
# Expected: 0 (or only in comments)

grep -r "ON DUPLICATE KEY" server/ | wc -l
# Expected: 0

grep -r "DELETE.*LIMIT" server/ | wc -l
# Expected: 0 (converted to subquery pattern)

# PostgreSQL patterns should be present
grep -r "\$1\|\$2" server/routes server/utils | wc -l
# Expected: 100+

grep -r "ON CONFLICT" server/ | wc -l
# Expected: 3

grep -r "EXTRACT\(EPOCH" server/ | wc -l
# Expected: 10+ (TIMESTAMPDIFF conversions)

grep -r "CURRENT_TIMESTAMP" server/ | wc -l
# Expected: 20+ (NOW() conversions)
```

### Syntax Validation

```bash
# Check all modified files for syntax errors
node --check server/routes/transferRoutes.js
node --check server/routes/adminRoutes.js
node --check server/utils/session-expiry-manager.js
node --check server/services/geminiKeyPool.js
node --check server/config/db-postgres.js
```

---

## Common Mistakes to Avoid

### ❌ Mistake 1: Wrong Parameter Order

```javascript
// WRONG - parameters in wrong order:
pool.execute('SELECT * FROM users WHERE id = $2 AND name = $1', [id, name])
         //                                      ↑ wrong

// CORRECT - parameters in correct order:
pool.execute('SELECT * FROM users WHERE id = $1 AND name = $2', [id, name])
         //                                      ↑ correct
```

**Prevention:** 
- Count `?` in query first
- Number them $1, $2, ... left to right
- Verify parameter array matches order

### ❌ Mistake 2: Incomplete ON DUPLICATE KEY Conversion

```javascript
// INCOMPLETE:
INSERT INTO table (...) VALUES (...) 
ON CONFLICT (id) DO UPDATE SET col = VALUES(col)
                              ↑ WRONG - should be EXCLUDED.col

// COMPLETE:
INSERT INTO table (...) VALUES (...)
ON CONFLICT (id) DO UPDATE SET col = EXCLUDED.col
                                           ↑ CORRECT
```

### ❌ Mistake 3: Missing INTERVAL Quotes

```javascript
// WRONG:
WHERE created_at > (CURRENT_TIMESTAMP - INTERVAL 7 DAY)
                                               ↑ missing quotes

// CORRECT:
WHERE created_at > (CURRENT_TIMESTAMP - INTERVAL '7 days')
                                               ↑ quoted
```

### ❌ Mistake 4: Forgetting DELETE...LIMIT Subquery

```javascript
// WRONG - PostgreSQL doesn't support LIMIT on DELETE:
DELETE FROM table WHERE condition LIMIT 100

// CORRECT - use subquery:
DELETE FROM table WHERE id IN (
  SELECT id FROM table WHERE condition LIMIT 100
)
```

---

## Code Review Checklist (For Each File)

Before committing each file:

- [ ] All `?` converted to `$N` (parameter order verified)
- [ ] All `ON DUPLICATE KEY UPDATE` → `ON CONFLICT ... DO UPDATE`
- [ ] All `VALUES(col)` → `EXCLUDED.col`
- [ ] All `DATE_ADD` and `DATE_SUB` converted
- [ ] All `TIMESTAMPDIFF` → `EXTRACT(EPOCH FROM ...)`
- [ ] All `DELETE ... LIMIT` → subquery pattern
- [ ] No backticks remain (or only in comments)
- [ ] `node --check` passes without errors
- [ ] No new warnings from linter/IDE
- [ ] Parameter counts match in all queries
- [ ] All comments updated to reflect PostgreSQL

---

## Commit Strategy

**After converting each file:**

```bash
# Verify syntax
node --check server/routes/transferRoutes.js

# Stage the file
git add server/routes/transferRoutes.js

# Commit with descriptive message
git commit -m "fix(transferRoutes): MySQL→PostgreSQL SQL conversion (68 queries)"
```

**Final commit after all files:**

```bash
git commit --amend -m "fix(phase-2): Complete MySQL→PostgreSQL code conversion

- server/routes/transferRoutes.js (68 queries)
- server/routes/adminRoutes.js (24 queries)
- server/utils/session-expiry-manager.js (10 queries)
- server/services/geminiKeyPool.js (5 queries)
- server/config/db-postgres.js (converter enhancements)

Total patterns converted: 150+
Time spent: X hours
"
```

---

## Effort Estimates by File

| File | Queries | Effort | Completed |
|------|---------|--------|-----------|
| transferRoutes.js | 68 | 5-6h | ⏳ |
| adminRoutes.js | 24 | 2h | ⏳ |
| session-expiry-manager.js | 10 | 1-2h | ⏳ |
| geminiKeyPool.js | 5 | 1h | ⏳ |
| authRoutes.js | 1 | 0.25h | ⏳ |
| db-postgres.js (converter) | - | 1-2h | ⏳ |
| **TOTAL** | **108** | **10-14h** | ⏳ |

---

## Phase 2 Completion Checklist

- [ ] All 5 files converted and syntax-checked
- [ ] All 150+ MySQL patterns replaced with PostgreSQL equivalents
- [ ] All changes committed locally
- [ ] Ready for Phase 3 (testing & validation)
- [ ] No `?` placeholders remain in SQL queries
- [ ] All `$N` placeholders correctly ordered
- [ ] All date/time functions converted
- [ ] All DELETE...LIMIT converted to subqueries
- [ ] All ON DUPLICATE KEY converted to ON CONFLICT

**All items complete?** → Ready for Phase 3!

---

## Quick Reference: Conversion Patterns

```
? → $1, $2, $3, ...
? → $1, $2, $3, ...

NOW() → CURRENT_TIMESTAMP

DATE_ADD(NOW(), INTERVAL 60 SECOND) 
→ (CURRENT_TIMESTAMP + INTERVAL '60 seconds')

DATE_SUB(NOW(), INTERVAL 7 DAY)
→ (CURRENT_TIMESTAMP - INTERVAL '7 days')

TIMESTAMPDIFF(SECOND, col1, col2)
→ EXTRACT(EPOCH FROM (col2 - col1))

ON DUPLICATE KEY UPDATE col = VALUES(col)
→ ON CONFLICT (id) DO UPDATE SET col = EXCLUDED.col

DELETE FROM table WHERE ... LIMIT 100
→ DELETE FROM table WHERE id IN (SELECT id FROM table WHERE ... LIMIT 100)

`identifier`
→ identifier (or "identifier" if reserved word)
```

**Next Phase:** Phase 3 (Testing & Validation)
