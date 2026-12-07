# AirIsDrop — GitHub Actions Workflow Map

> Last updated: 2026-12 (workflow consolidation)
>
> **Canonical production deployment path: `deploy-production.yml`**
> All other deploy workflows are archived (manual-dispatch only).

---

## Active Workflows

| File | Trigger | Purpose |
|------|---------|---------|
| `deploy-production.yml` | push→main, manual | **CANONICAL PRODUCTION** — lint → sync Render env vars → Firebase Hosting deploy → health check → Ansible DB init → optional Playwright E2E |
| `deploy-uat.yml` | manual dispatch | Deploy to Firebase UAT preview channel for stakeholder review |
| `qa_pipeline.yml` | push→main/develop/uat, PR, manual, schedule | Full-stack QA: Playwright E2E, DB audit, visual regression |
| `ci.yml` | push→main, PR | Node.js syntax check, Firebase/YAML validation, unit tests |
| `hybrid-e2e-ci.yml` | push→main/uat, PR, manual | Hybrid monorepo E2E + DB audit across web and Flutter targets |
| `ct_pipeline.yml` | PR | Continuous testing + Android production build validation |
| `audit.yml` | push→main, PR | Full-stack UI and API audit (Playwright + Selenium) |

---

## Archived Workflows (manual-dispatch only — no auto-triggers)

These were disabled 2026-12 because they duplicate `deploy-production.yml` or are outdated.
They remain in the repo for reference but will never fire automatically.

| File | Why archived |
|------|-------------|
| `airisdrop-ci.yml` | Duplicate of `deploy-production.yml` + `qa_pipeline.yml` |
| `deploy.yml` | Older consolidated deploy, superseded by `deploy-production.yml` |
| `deploy-main.yml` | Firebase-only deploy, superseded by `deploy-production.yml` |
| `deploy-staging.yml` | Docker-based staging deploy; no active staging env |
| `deploy_main.yml` | Flutter-only, outdated, superseded by `deploy-production.yml` |
| `deploy_uat.yml` | Superseded by `deploy-uat.yml` (canonical UAT workflow) |
| `main_deploy.yml` | Had corrupted UTF-16 encoding; superseded by `deploy-production.yml` |
| `production-ci.yml` | Duplicate CI pipeline, superseded by `ci.yml` + `deploy-production.yml` |

---

## Deployment Decision Tree

```
Push to main
  │
  ├─► deploy-production.yml (auto)
  │     ├─ lint gate
  │     ├─ sync_render_env (if RENDER_API_KEY secret set)
  │     ├─ deploy Firebase Hosting
  │     ├─ verify Render /api/health
  │     └─ ansible_verify (if DB_HOST secret set)
  │
  ├─► ci.yml (auto) — syntax + validation
  ├─► qa_pipeline.yml (auto) — E2E tests
  ├─► hybrid-e2e-ci.yml (auto) — monorepo E2E
  └─► audit.yml (auto) — UI/API audit

Manual trigger only:
  └─► deploy-uat.yml — UAT preview channel
```

---

## Required GitHub Secrets

| Secret | Used by | Purpose |
|--------|---------|---------|
| `RENDER_API_KEY` | `deploy-production.yml:sync_render_env` | Push DB env vars to Render automatically |
| `DB_PASSWORD` | `deploy-production.yml:sync_render_env` + `ansible_verify` | Aiven avnadmin password |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_NAME` | `deploy-production.yml:ansible_verify` | DB connection for Ansible |
| `FIREBASE_SERVICE_ACCOUNT` | `deploy-production.yml:deploy_firebase` | Firebase Hosting deploy |
| `GITHUB_TOKEN` | all | Auto-provided by GitHub Actions |
