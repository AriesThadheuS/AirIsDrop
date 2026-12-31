# PostgreSQL Query Conversion Reference

## Index

1. [Parameter Syntax](#parameter-syntax)
2. [INSERT Queries](#insert-queries)
3. [SELECT Queries](#select-queries)
4. [UPDATE Queries](#update-queries)
5. [DELETE Queries](#delete-queries)
6. [UPSERT Queries](#upsert-queries)
7. [Transactions](#transactions)
8. [Functions & Procedures](#functions--procedures)
9. [Date/Time Functions](#datetime-functions)
10. [JSON Operations](#json-operations)
11. [Type Casting](#type-casting)
12. [Gotchas & Fixes](#gotchas--fixes)

---

## Parameter Syntax

### MySQL (db.js)
```javascript
pool.query('SELECT * FROM users WHERE id = ? AND status = ?', [userId, 'active']);
```

### PostgreSQL (db-postgres.js)
```javascript
db.query('SELECT * FROM users WHERE id = $1 AND status = $2', [userId, 'active']);
```

### Key Rules
- **1-indexed:** `$1` is first param, `$2` is second, etc.
- **Array order matters:** `[userId, 'active']` → `$1 = userId`, `$2 = 'active'`
- **Never escape:** Use `$1, $2, ...` not `'$1'` or `\$1`
- **Type coercion:** PostgreSQL handles types automatically (like MySQL)

---

## INSERT Queries

### Single Row

**MySQL:**
```javascript
pool.query(
  'INSERT INTO users (id, name, email) VALUES (?, ?, ?)',
  [userId, 'Alice', 'alice@example.com']
);
```

**PostgreSQL:**
```javascript
db.query(
  'INSERT INTO users (id, name, email) VALUES ($1, $2, $3)',
  [userId, 'Alice', 'alice@example.com']
);
```

### Multiple Rows (Batch Insert)

**MySQL:**
```javascript
pool.query(
  'INSERT INTO events (user_id, type, timestamp) VALUES (?, ?, ?), (?, ?, ?)',
  [user1, 'login', ts1, user2, 'logout', ts2]
);
```

**PostgreSQL:**
```javascript
db.query(
  'INSERT INTO events (user_id, type, timestamp) VALUES ($1, $2, $3), ($4, $5, $6)',
  [user1, 'login', ts1, user2, 'logout', ts2]
);
```

### With RETURNING (PostgreSQL advantage)

**MySQL (no native RETURNING):**
```javascript
// Insert, then SELECT to get generated ID
const result = await pool.query('INSERT INTO users (name) VALUES (?)', ['Bob']);
const id = result.insertId;  // MySQL-specific
```

**PostgreSQL (native RETURNING):**
```javascript
// Get generated ID directly
const result = await db.query(
  'INSERT INTO users (name) VALUES ($1) RETURNING id, created_at',
  ['Bob']
);
const id = result.rows[0].id;
const createdAt = result.rows[0].created_at;
```

---

## SELECT Queries

### Basic SELECT

**MySQL:**
```javascript
pool.query('SELECT * FROM users WHERE id = ?', [userId]);
```

**PostgreSQL:**
```javascript
db.query('SELECT * FROM users WHERE id = $1', [userId]);
```

### SELECT with LIMIT

**MySQL:**
```javascript
pool.query('SELECT * FROM events ORDER BY timestamp DESC LIMIT ? OFFSET ?', [10, 0]);
```

**PostgreSQL:**
```javascript
db.query('SELECT * FROM events ORDER BY timestamp DESC LIMIT $1 OFFSET $2', [10, 0]);
```

### SELECT with Complex Conditions

**MySQL:**
```javascript
pool.query(
  'SELECT * FROM users WHERE status = ? AND created_at >= ? AND id NOT IN (?, ?)',
  ['active', startDate, blockedId1, blockedId2]
);
```

**PostgreSQL:**
```javascript
db.query(
  'SELECT * FROM users WHERE status = $1 AND created_at >= $2 AND id NOT IN ($3, $4)',
  ['active', startDate, blockedId1, blockedId2]
);
```

### SELECT with JOIN

**MySQL:**
```javascript
pool.query(`
  SELECT u.id, u.name, e.event_type
  FROM users u
  LEFT JOIN events e ON u.id = e.user_id
  WHERE u.id = ?
`, [userId]);
```

**PostgreSQL:**
```javascript
db.query(`
  SELECT u.id, u.name, e.event_type
  FROM users u
  LEFT JOIN events e ON u.id = e.user_id
  WHERE u.id = $1
`, [userId]);
```

### SELECT with COUNT/GROUP BY

**MySQL:**
```javascript
pool.query(`
  SELECT status, COUNT(*) as count
  FROM users
  WHERE created_at >= ?
  GROUP BY status
`, [startDate]);
```

**PostgreSQL:**
```javascript
db.query(`
  SELECT status, COUNT(*) as count
  FROM users
  WHERE created_at >= $1
  GROUP BY status
`, [startDate]);
```

---

## UPDATE Queries

### Single Column Update

**MySQL:**
```javascript
pool.query('UPDATE users SET status = ? WHERE id = ?', ['inactive', userId]);
```

**PostgreSQL:**
```javascript
db.query('UPDATE users SET status = $1 WHERE id = $2', ['inactive', userId]);
```

### Multiple Column Update

**MySQL:**
```javascript
pool.query(
  'UPDATE users SET name = ?, email = ?, updated_at = NOW() WHERE id = ?',
  ['Alice Updated', 'alice2@example.com', userId]
);
```

**PostgreSQL:**
```javascript
db.query(
  'UPDATE users SET name = $1, email = $2, updated_at = NOW() WHERE id = $3',
  ['Alice Updated', 'alice2@example.com', userId]
);
```

### UPDATE with Condition

**MySQL:**
```javascript
pool.query(
  'UPDATE users SET attempts = attempts + 1 WHERE id = ? AND attempts < ?',
  [userId, maxAttempts]
);
```

**PostgreSQL:**
```javascript
db.query(
  'UPDATE users SET attempts = attempts + 1 WHERE id = $1 AND attempts < $2',
  [userId, maxAttempts]
);
```

### UPDATE with RETURNING (PostgreSQL)

**MySQL:**
```javascript
// Update, then SELECT
await pool.query('UPDATE users SET status = ? WHERE id = ?', ['active', userId]);
const user = await pool.query('SELECT * FROM users WHERE id = ?', [userId]);
```

**PostgreSQL (simpler):**
```javascript
const result = await db.query(
  'UPDATE users SET status = $1 WHERE id = $2 RETURNING *',
  ['active', userId]
);
const user = result.rows[0];
```

---

## DELETE Queries

### Simple DELETE

**MySQL:**
```javascript
pool.query('DELETE FROM sessions WHERE id = ?', [sessionId]);
```

**PostgreSQL:**
```javascript
db.query('DELETE FROM sessions WHERE id = $1', [sessionId]);
```

### DELETE with Condition

**MySQL:**
```javascript
pool.query('DELETE FROM sessions WHERE user_id = ? AND expires_at < NOW()', [userId]);
```

**PostgreSQL:**
```javascript
db.query('DELETE FROM sessions WHERE user_id = $1 AND expires_at < NOW()', [userId]);
```

### DELETE with RETURNING (PostgreSQL)

**MySQL:**
```javascript
// Can't get deleted rows easily
await pool.query('DELETE FROM users WHERE id = ?', [userId]);
```

**PostgreSQL:**
```javascript
const result = await db.query(
  'DELETE FROM users WHERE id = $1 RETURNING *',
  [userId]
);
console.log('Deleted user:', result.rows[0]);
```

---

## UPSERT Queries

### MySQL: ON DUPLICATE KEY UPDATE

**MySQL:**
```javascript
pool.query(`
  INSERT INTO user_settings (user_id, theme, notifications)
  VALUES (?, ?, ?)
  ON DUPLICATE KEY UPDATE 
    theme = VALUES(theme),
    notifications = VALUES(notifications)
`, [userId, 'dark', true]);
```

### PostgreSQL: ON CONFLICT

**PostgreSQL:**
```javascript
db.query(`
  INSERT INTO user_settings (user_id, theme, notifications)
  VALUES ($1, $2, $3)
  ON CONFLICT (user_id) DO UPDATE SET
    theme = $2,
    notifications = $3
`, [userId, 'dark', true]);
```

**Key Difference:** 
- MySQL: `VALUES(col)` references the new values
- PostgreSQL: Use positional params `$2, $3` or `EXCLUDED.col`

### PostgreSQL Alternative: Using EXCLUDED

```javascript
db.query(`
  INSERT INTO user_settings (user_id, theme, notifications)
  VALUES ($1, $2, $3)
  ON CONFLICT (user_id) DO UPDATE SET
    theme = EXCLUDED.theme,
    notifications = EXCLUDED.notifications
`, [userId, 'dark', true]);
```

This is clearer: `EXCLUDED` refers to the row that would have been inserted.

### Complex UPSERT (MySQL → PostgreSQL)

**MySQL (old):**
```javascript
pool.query(`
  INSERT INTO users (id, name, login_count, last_login)
  VALUES (?, ?, 1, NOW())
  ON DUPLICATE KEY UPDATE
    login_count = login_count + 1,
    last_login = NOW()
`, [userId, userName]);
```

**PostgreSQL (new):**
```javascript
db.query(`
  INSERT INTO users (id, name, login_count, last_login)
  VALUES ($1, $2, 1, NOW())
  ON CONFLICT (id) DO UPDATE SET
    login_count = users.login_count + 1,
    last_login = NOW()
`, [userId, userName]);
```

**Note:** In PostgreSQL, reference the existing table: `users.login_count`, not `EXCLUDED.login_count`.

---

## Transactions

### MySQL (db.js)

```javascript
const result = await db.withTransaction(async (conn) => {
  await conn.query('INSERT INTO events (user_id, type) VALUES (?, ?)', [userId, 'transfer']);
  await conn.query('UPDATE balances SET amount = amount - ? WHERE user_id = ?', [amount, userId]);
  return { success: true };
});
```

### PostgreSQL (db-postgres.js)

**Identical API — no code change:**
```javascript
const result = await db.withTransaction(async (conn) => {
  await conn.query('INSERT INTO events (user_id, type) VALUES ($1, $2)', [userId, 'transfer']);
  await conn.query('UPDATE balances SET amount = amount - $1 WHERE user_id = $2', [amount, userId]);
  return { success: true };
});
```

**Key:** `withTransaction()` is implemented in both db.js and db-postgres.js with the same interface.

---

## Functions & Procedures

### Stored Procedure (MySQL)

**MySQL:**
```sql
DELIMITER //
CREATE PROCEDURE sp_update_user_status(
  IN p_user_id INT,
  IN p_status VARCHAR(50)
)
BEGIN
  UPDATE users SET status = p_status WHERE id = p_user_id;
END //
DELIMITER ;
```

Call from code:
```javascript
pool.query('CALL sp_update_user_status(?, ?)', [userId, 'active']);
```

### PostgreSQL Function

**PostgreSQL equivalent:**
```sql
CREATE OR REPLACE FUNCTION update_user_status(
  p_user_id INT,
  p_status VARCHAR
)
RETURNS void AS $$
BEGIN
  UPDATE users SET status = p_status WHERE id = p_user_id;
END;
$$ LANGUAGE plpgsql;
```

Call from code:
```javascript
db.query('SELECT update_user_status($1, $2)', [userId, 'active']);
```

**Difference:** PostgreSQL uses `SELECT` to call functions; MySQL uses `CALL`.

---

## Date/Time Functions

### Both Databases (No Change)

| Function | MySQL | PostgreSQL | Notes |
|----------|-------|-----------|-------|
| `NOW()` | ✅ | ✅ | Current timestamp |
| `CURRENT_TIMESTAMP` | ✅ | ✅ | Current timestamp (with timezone in PG) |
| `DATE_ADD()` | ✅ | ❌ | Use `+` operator |
| `DATE_SUB()` | ✅ | ❌ | Use `-` operator |
| `EXTRACT()` | Partial | ✅ | Extract year/month/day |

### Examples

**MySQL:**
```javascript
pool.query(
  'SELECT * FROM events WHERE created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)',
  []
);
```

**PostgreSQL:**
```javascript
db.query(
  'SELECT * FROM events WHERE created_at >= NOW() - INTERVAL \'7 days\'',
  []
);
```

### Interval Syntax

**MySQL:**
```javascript
pool.query('SELECT * FROM sessions WHERE expires_at > DATE_ADD(NOW(), INTERVAL 1 HOUR)', []);
```

**PostgreSQL:**
```javascript
db.query('SELECT * FROM sessions WHERE expires_at > NOW() + INTERVAL \'1 hour\'', []);
```

---

## JSON Operations

### Both Databases (Mostly Same)

**MySQL (JSON):**
```javascript
pool.query(
  'INSERT INTO events (user_id, metadata) VALUES (?, ?)',
  [userId, JSON.stringify({ ip: '192.168.1.1', browser: 'Chrome' })]
);
```

**PostgreSQL (JSONB recommended):**
```javascript
db.query(
  'INSERT INTO events (user_id, metadata) VALUES ($1, $2)',
  [userId, JSON.stringify({ ip: '192.168.1.1', browser: 'Chrome' })]
);
```

**No code change** — use `JSON.stringify()` and `JSON.parse()` as before.

### JSON Access

**MySQL:**
```sql
SELECT JSON_EXTRACT(metadata, '$.ip') as ip FROM events WHERE id = ?
```

**PostgreSQL:**
```sql
SELECT metadata->>'ip' as ip FROM events WHERE id = $1
```

**In code (recommended way — parse client-side):**

```javascript
const result = await db.query('SELECT metadata FROM events WHERE id = $1', [eventId]);
const metadata = JSON.parse(result.rows[0].metadata);
const ip = metadata.ip;
```

---

## Type Casting

### MySQL

```javascript
pool.query('SELECT CAST(user_id AS CHAR) FROM events WHERE id = ?', [eventId]);
```

### PostgreSQL

```javascript
db.query('SELECT CAST(user_id AS VARCHAR) FROM events WHERE id = $1', [eventId]);
```

Or with PostgreSQL shorthand:
```javascript
db.query('SELECT user_id::VARCHAR FROM events WHERE id = $1', [eventId]);
```

### Common Type Casts

| MySQL | PostgreSQL | Notes |
|-------|-----------|-------|
| `CAST(x AS CHAR)` | `CAST(x AS VARCHAR)` or `x::VARCHAR` | String |
| `CAST(x AS INT)` | `CAST(x AS INT)` or `x::INT` | Integer |
| `CAST(x AS DOUBLE)` | `CAST(x AS DOUBLE PRECISION)` or `x::DOUBLE` | Float |
| `CAST(x AS DATETIME)` | `CAST(x AS TIMESTAMP)` or `x::TIMESTAMP` | DateTime |

---

## Gotchas & Fixes

### Gotcha 1: Off-by-One Parameter Index

**Wrong:**
```javascript
// 2 parameters but using $1, $2, $3
db.query('SELECT * FROM users WHERE id = $1 AND status = $2 AND type = $3', [userId, status]);
```

**Right:**
```javascript
// 2 parameters = $1, $2
db.query('SELECT * FROM users WHERE id = $1 AND status = $2', [userId, status]);
```

### Gotcha 2: Forgetting $ in Parameter

**Wrong:**
```javascript
db.query('SELECT * FROM users WHERE id = 1', []);  // Hardcoded, not parameterized
```

**Right:**
```javascript
db.query('SELECT * FROM users WHERE id = $1', [userId]);
```

### Gotcha 3: NULL Handling

**Both databases handle NULL identically:**

```javascript
// Find users with no email
db.query('SELECT * FROM users WHERE email IS NULL', []);

// Update email to NULL
db.query('UPDATE users SET email = NULL WHERE id = $1', [userId]);

// Don't use $1 for NULL
// Wrong: db.query('WHERE email = $1', [null])  → This checks for the NULL value
// Correct: db.query('WHERE email IS NULL', [])
```

### Gotcha 4: ENUM Types in PostgreSQL

**MySQL:**
```javascript
pool.query('INSERT INTO users (chirality) VALUES (?)', ['LEFT']);
```

**PostgreSQL (same code, but define enum first):**
```javascript
// In schemas-postgres.sql:
// CREATE TYPE chirality_enum AS ENUM ('LEFT', 'RIGHT');

// Then in code (unchanged):
db.query('INSERT INTO users (chirality) VALUES ($1)', ['LEFT']);
```

PostgreSQL automatically validates that `'LEFT'` is in the enum definition.

### Gotcha 5: LIMIT without OFFSET

**Both databases:**
```javascript
// OK in both
db.query('SELECT * FROM users LIMIT $1', [10]);

// In PostgreSQL, LIMIT is an alias for FETCH FIRST
db.query('SELECT * FROM users FETCH FIRST $1 ROWS ONLY', [10]);
```

### Gotcha 6: String Escaping (Always Use Parameters)

**Wrong (SQL injection vulnerability):**
```javascript
const sql = `SELECT * FROM users WHERE name = '${userInput}'`;
db.query(sql, []);
```

**Right:**
```javascript
db.query('SELECT * FROM users WHERE name = $1', [userInput]);
```

Parameterized queries escape automatically.

### Gotcha 7: Boolean Values

**MySQL & PostgreSQL:**
```javascript
db.query('UPDATE users SET active = $1 WHERE id = $2', [true, userId]);
```

Both convert JavaScript `true` → SQL `TRUE` automatically.

### Gotcha 8: Empty Result Sets

**Both databases return empty array:**

```javascript
const result = await db.query('SELECT * FROM users WHERE id = $1', [999]);
console.log(result.rows);  // []
console.log(result.rows.length);  // 0
```

Don't check `result.rows[0]` without checking length first.

### Gotcha 9: Case Sensitivity (Table Names)

**MySQL (case-insensitive on Windows/Mac):**
```javascript
pool.query('SELECT * FROM Users');  // ✅ Works (finds `users` table)
```

**PostgreSQL (case-sensitive):**
```javascript
db.query('SELECT * FROM Users');  // ❌ Error (no such table)
db.query('SELECT * FROM users');  // ✅ Works
```

**Rule:** Always use lowercase table names for PostgreSQL compatibility.

### Gotcha 10: AUTO_INCREMENT vs SERIAL

**MySQL:**
```javascript
// User doesn't specify ID; database generates it
pool.query('INSERT INTO users (name) VALUES (?)', ['Alice']);
// Returns insertId automatically
```

**PostgreSQL (same code, but use RETURNING for ID):**
```javascript
// User doesn't specify ID; database generates it
const result = await db.query(
  'INSERT INTO users (name) VALUES ($1) RETURNING id',
  ['Alice']
);
const newId = result.rows[0].id;
```

---

## Migration Checklist

For each query file, check:

- [ ] All `?` converted to `$1, $2, ...` (1-indexed)
- [ ] Parameter array matches placeholder count
- [ ] ON DUPLICATE KEY UPDATE converted to ON CONFLICT
- [ ] Table names are lowercase
- [ ] No string concatenation with user input
- [ ] NULL handling using IS NULL (not = NULL)
- [ ] RETURNING used instead of separate SELECT (where applicable)
- [ ] Stored procedures converted to PostgreSQL functions (if used)
- [ ] AUTO_INCREMENT converted to SERIAL
- [ ] All MySQL DATE_ADD/DATE_SUB converted to interval syntax

---

## Testing Conversion

### Quick Test: Run One Query

**Local PostgreSQL:**
```bash
psql -U postgres -d airisdrop -c "SELECT * FROM users LIMIT 5;"
```

**Check parameter syntax:**
```javascript
db.query('SELECT * FROM users WHERE id = $1', [1])
  .then(r => console.log(r.rows))
  .catch(e => console.error(e));
```

---

## References

- PostgreSQL Docs: https://www.postgresql.org/docs/current/
- pg (Node.js) Docs: https://node-postgres.com/
- Supabase Docs: https://supabase.com/docs
- MySQL to PostgreSQL: https://wiki.postgresql.org/wiki/Things_to_find_out_about_PostgreSQL
