# ─────────────────────────────────────────────────────────────────────────────
# Run Playwright Tests Against Production (airisdrop.web.app)
# ─────────────────────────────────────────────────────────────────────────────

Write-Host "`n═══════════════════════════════════════════════════════════════" -ForegroundColor Blue
Write-Host "  AirIsDrop Production Test Suite" -ForegroundColor Blue
Write-Host "═══════════════════════════════════════════════════════════════`n" -ForegroundColor Blue

Write-Host "Target: https://airisdrop.web.app" -ForegroundColor Cyan
Write-Host "Tests: 20 Playwright E2E tests`n" -ForegroundColor Cyan

$env:BASE_URL = "https://airisdrop.web.app"
$env:API_URL = "http://localhost:5000"

Write-Host "Starting test execution...`n" -ForegroundColor Yellow

npx playwright test e2e/airisdrop-integration.spec.ts --reporter=list

if ($LASTEXITCODE -eq 0) {
    Write-Host "`n✅ All tests PASSED!" -ForegroundColor Green
    Write-Host "   View report: npx playwright show-report`n" -ForegroundColor Green
} else {
    Write-Host "`n❌ Some tests FAILED" -ForegroundColor Red
    Write-Host "   View report: npx playwright show-report`n" -ForegroundColor Red
}

Write-Host "Production URLs:" -ForegroundColor Yellow
Write-Host "  Landing:  https://airisdrop.web.app/landing.html"
Write-Host "  Login:    https://airisdrop.web.app/login.html"
Write-Host "  Signup:   https://airisdrop.web.app/signup.html"
Write-Host "  Home:     https://airisdrop.web.app/home.html`n"
