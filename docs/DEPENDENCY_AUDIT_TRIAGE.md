# AirIsDrop — Dependency Audit Triage (`npm audit --omit=dev`)

## 1. Before / After Counts

| Scope | Before | After |
|---|---|---|
| **Root (`package.json`, `--omit=dev`)** | `63` (`54` moderate, `8` high, `1` critical) | `53` (`51` moderate, `2` high, `0` critical) |
| **Server (`server/package.json`, `--omit=dev`)** | `57` (`52` moderate, `5` high, `0` critical) | `53` (`51` moderate, `2` high, `0` critical) |

## 2. Remediation Applied

- Refreshed root and `server/` lockfiles after pruning unused `crypto-js`, `node-cron`, and `ws` (`P2-A3`).
- Applied non-breaking `npm audit fix --omit=dev --package-lock-only`:
  - Eliminated the **1 critical** (`websocket-driver`) and reduced **high** advisories (`8 -> 2` in root, `5 -> 2` in `server/`).

## 3. Remaining Upstream / Breaking Advisories (Deferred)

| Package / Chain | Severity | Reason Deferred | Risk & Mitigation |
|---|---|---|---|
| `@opentelemetry/auto-instrumentations-node` / `@opentelemetry/sdk-node` / `@opentelemetry/core` | Moderate / High (`2`) | Fix requires breaking major upgrade (`@opentelemetry/auto-instrumentations-node@0.85.0`, `@opentelemetry/exporter-trace-otlp-http@0.303.0`). | Tracing is opt-in/internal; `logger.js` redacts secrets/PII before emission. |
| `firebase-admin` → `gaxios`/`google-gax`/`uuid <11.1.1` | Moderate | Fix requires `uuid@14.0.3` / `firebase-admin` breaking major bump. | Only affects `uuid` v3/v5/v6 buffer bounds when passing raw `buf`; AirIsDrop uses `crypto.randomUUID()` and `uuid` v4. |
