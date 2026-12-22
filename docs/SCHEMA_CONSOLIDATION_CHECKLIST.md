# AirIsDrop — Schema Consolidation Checklist

**Status:** Deferred to dedicated database sprint  
**Rationale:** Current runtime ensures are green; extraction+consolidation requires careful DBA review

## Background

The codebase has 5 stray schema files + scattered `CREATE TABLE IF NOT EXISTS` ensures across 15+ source files:

**Stray files (to retire):**
- `sql/schema.sql` (7.3 KB) — appears to be v1 schema
- `database/schema.sql` (11.6 KB) — appears to be v2 schema

**Tracked runtime ensures (in source code):**
- `server/routes/p2pRoutes.js` → `p2p_sessions`, `transfer_verification_pairs`
- `server/routes/transferRoutes.js` → `transfer_downloads`, `encrypted_file_links`
- `server/controllers/authController.js` → `users` base table
- `server/routes/userBiometricRoutes.js` → `hand_biometrics` (via config/db.js)
- `server/server.js` → various migrations

**Issues identified:**
- Schema split-brain: `users.id` (INT), `users.uid` (VARCHAR), `users.user_id` (CHAR(36)) naming inconsistency
- Collation mismatch: some tables `utf8mb4_0900_ai_ci`, some `unicode_ci`
- Foreign keys may not align across stray vs. runtime schema versions

## Pre-Consolidation Tasks

- [ ] Export current `defaultdb` schema: `mysqldump -d defaultdb > current_schema.sql`
- [ ] Extract all `CREATE TABLE IF NOT EXISTS` from source code
- [ ] Cross-reference with Aiven MySQL actual schema (via console)
- [ ] Document any discrepancies

## Consolidation Plan

1. **Extract runtime ensures** from source into temp migration file
2. **De-duplicate** tables (remove from both stray files)
3. **Normalize collation** to single `utf8mb4_0900_ai_ci`
4. **Fix FK references** to use canonical PK names
5. **Regenerate `sql/setup_canonical.sql`** as the single source of truth
6. **Test in staging** against full QA suite
7. **Staged rollout** with zero-downtime on prod (blue/green)

## Retirement Plan

**After successful consolidation:**
- `git rm sql/schema.sql database/schema.sql`
- Add migration notes to `CHANGELOG.md`
- Archive old schemas to `docs/archive/schema_v1_v2.sql` (reference only)
- Update CI: remove any references to stray schema files

## Estimated Effort

- DBA time: 4–6 hours
- Testing: 2–3 hours
- Staging rollout: 1 hour
- Prod deployment: 2–4 hours (zero-downtime)

**Total:** ~10 hours over 2–3 days

---

*Action: Schedule with DBA after Phase 3 deployment. Not blocking for current release.*
