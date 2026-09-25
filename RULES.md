# AirIsDrop — Development & Security Guidelines

## 1. Dual-Branch Strategy
* `main`: **Production Branch**. Strictly reflects deployed production code on `airisdrop.web.app`. All commits trigger `.github/workflows/deploy_main.yml`.
* `UAT`: **User Acceptance Testing Branch**. Reflects staging builds on `airisdrop-uat.web.app`. All commits trigger `.github/workflows/deploy_uat.yml`.

---

## 2. Commit Message Conventions
All commit messages must adhere to conventional commit standards:
* `feat:` New features or UI capabilities (e.g., `feat: implement 2-attempt PIN edit guard`).
* `fix:` Bug fixes or structural corrections (e.g., `fix: resolve MediaPipe frame loop dropping on web`).
* `refactor:` Non-functional code enhancements or structural cleanups (e.g., `refactor: standardize IndexedDB helper`).
* `chore:` Infrastructure, pipeline, or dependency updates (e.g., `chore: add PM2 log rotation setup script`).

---

## 3. Security Mandates
1. **Zero Secrets in Code**: Never commit plain API keys, Firebase service account JSON files, or database credentials. Use `.env` variables.
2. **PIN Modification Guard**: Ensure `pin_edit_count <= 2` is enforced in both frontend validation and backend MySQL transactions.
3. **Client-Side AES Encryption**: Payloads must be encrypted before network transmission. Unencrypted raw binaries must never hit the backend staging endpoint.
4. **Static Code Analysis**: All pull requests and commits must pass `flutter analyze` with 0 errors and 0 warnings prior to merging into `main` or `UAT`.
