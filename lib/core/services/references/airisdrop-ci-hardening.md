=== AirIsDrop CI Hardening Reference (Verified Session) ===
Verified workflow (no synthetic results):
- SQL: idempotent procedure add_users_role_col (CREATE PROCEDURE IF NOT EXISTS + conditional ALTER + DROP)
- CI: .github/workflows/ci.yml with mysql:8.0 service (health-cmd, health-interval/retries/retries=10)
- DB vars: DB_USER=root, DB_PASSWORD=Aries@123, DB_NAME=airisdrop
- Flutter color API: .withOpacity() deprecated info-level in Flutter 3.22; .withValues(alpha:) introduces syntax errors in const expressions; must keep .withOpacity()
- Zero-defect: 0 flutter analyze errors verified by real execution
- Never fabricate CI/test/deploy results
