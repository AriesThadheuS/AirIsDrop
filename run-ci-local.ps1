Write-Host "=== AirIsDrop Local CI ===" -ForegroundColor Green
python e2e/db_audit.py
npx playwright test --project=chromium
Write-Host "=== Done ===" -ForegroundColor Green
