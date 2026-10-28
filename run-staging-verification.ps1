# ─────────────────────────────────────────────────────────────────────────────
# AirIsDrop Staging Verification - PowerShell Runner
# ─────────────────────────────────────────────────────────────────────────────
#
# Usage:
#   .\run-staging-verification.ps1 -Backend -Frontend -Tests
#   .\run-staging-verification.ps1 -All
#
# Options:
#   -Backend    Start backend server (port 5000)
#   -Frontend   Start frontend server (port 8080)
#   -Tests      Run Playwright E2E tests
#   -API        Run backend API contract tests (requires Git Bash/WSL)
#   -All        Run all verification steps
#
# ─────────────────────────────────────────────────────────────────────────────

param(
    [switch]$Backend,
    [switch]$Frontend,
    [switch]$Tests,
    [switch]$API,
    [switch]$All,
    [switch]$Help
)

$ErrorActionPreference = "Continue"

# Colors
function Write-Success { param($msg) Write-Host $msg -ForegroundColor Green }
function Write-Error { param($msg) Write-Host $msg -ForegroundColor Red }
function Write-Info { param($msg) Write-Host $msg -ForegroundColor Cyan }
function Write-Warning { param($msg) Write-Host $msg -ForegroundColor Yellow }

# Banner
Write-Host "`n═══════════════════════════════════════════════════════════════" -ForegroundColor Blue
Write-Host "  AirIsDrop Staging Verification Runner" -ForegroundColor Blue
Write-Host "═══════════════════════════════════════════════════════════════`n" -ForegroundColor Blue

if ($Help) {
    Write-Host "Usage:"
    Write-Host "  .\run-staging-verification.ps1 -Backend       # Start backend server"
    Write-Host "  .\run-staging-verification.ps1 -Frontend      # Start frontend server"
    Write-Host "  .\run-staging-verification.ps1 -Tests         # Run Playwright tests"
    Write-Host "  .\run-staging-verification.ps1 -API           # Run API contract tests"
    Write-Host "  .\run-staging-verification.ps1 -All           # Run everything"
    Write-Host ""
    exit 0
}

# ─────────────────────────────────────────────────────────────────────────────
# 1. Pre-flight Checks
# ─────────────────────────────────────────────────────────────────────────────

Write-Info "[1/6] Running pre-flight checks..."

# Check Node.js
try {
    $nodeVersion = node --version
    Write-Success "  ✓ Node.js installed: $nodeVersion"
} catch {
    Write-Error "  ✗ Node.js not found. Install from https://nodejs.org/"
    exit 1
}

# Check npm
try {
    $npmVersion = npm --version
    Write-Success "  ✓ npm installed: v$npmVersion"
} catch {
    Write-Error "  ✗ npm not found"
    exit 1
}

# Check MySQL
$mysqlRunning = Test-NetConnection -ComputerName localhost -Port 3306 -InformationLevel Quiet -WarningAction SilentlyContinue
if ($mysqlRunning) {
    Write-Success "  ✓ MySQL running on port 3306"
} else {
    Write-Warning "  ⚠ MySQL not detected on port 3306. Backend may fail to start."
}

# Check .env file
if (Test-Path ".env") {
    Write-Success "  ✓ .env file exists"
} else {
    Write-Warning "  ⚠ .env file not found. Copy from .env.example"
    Write-Host "    Run: Copy-Item .env.example .env"
}

# Check node_modules
if (Test-Path "node_modules") {
    Write-Success "  ✓ node_modules exists"
} else {
    Write-Warning "  ⚠ node_modules not found. Running npm install..."
    npm install
}

Write-Host ""

# ─────────────────────────────────────────────────────────────────────────────
# 2. Backend Server
# ─────────────────────────────────────────────────────────────────────────────

if ($Backend -or $All) {
    Write-Info "[2/6] Starting backend server (port 5000)..."
    
    # Check if port 5000 is already in use
    $backendRunning = Test-NetConnection -ComputerName localhost -Port 5000 -InformationLevel Quiet -WarningAction SilentlyContinue
    
    if ($backendRunning) {
        Write-Warning "  ⚠ Backend already running on port 5000"
    } else {
        Write-Host "  Starting Express server..."
        Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$PWD'; npm start" -WindowStyle Normal
        Write-Success "  ✓ Backend server starting in new window"
        Write-Host "    Waiting 5 seconds for server to boot..."
        Start-Sleep -Seconds 5
    }
    
    # Verify backend health
    try {
        $response = Invoke-WebRequest -Uri "http://localhost:5000/health" -Method GET -UseBasicParsing -TimeoutSec 5
        if ($response.StatusCode -eq 200) {
            Write-Success "  ✓ Backend health check passed"
            $health = $response.Content | ConvertFrom-Json
            Write-Host "    Status: $($health.status)"
            Write-Host "    DB: $($health.db)"
        }
    } catch {
        Write-Error "  ✗ Backend health check failed: $_"
    }
    
    Write-Host ""
}

# ─────────────────────────────────────────────────────────────────────────────
# 3. Frontend Server
# ─────────────────────────────────────────────────────────────────────────────

if ($Frontend -or $All) {
    Write-Info "[3/6] Starting frontend server (port 8080)..."
    
    # Check if port 8080 is already in use
    $frontendRunning = Test-NetConnection -ComputerName localhost -Port 8080 -InformationLevel Quiet -WarningAction SilentlyContinue
    
    if ($frontendRunning) {
        Write-Warning "  ⚠ Frontend already running on port 8080"
    } else {
        Write-Host "  Starting HTTP server..."
        Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$PWD\web'; npx http-server -p 8080 -c-1" -WindowStyle Normal
        Write-Success "  ✓ Frontend server starting in new window"
        Write-Host "    Waiting 3 seconds for server to boot..."
        Start-Sleep -Seconds 3
    }
    
    # Verify frontend serving
    try {
        $response = Invoke-WebRequest -Uri "http://localhost:8080/landing.html" -Method GET -UseBasicParsing -TimeoutSec 5
        if ($response.StatusCode -eq 200) {
            Write-Success "  ✓ Frontend serving successfully"
            Write-Host "    Landing page size: $($response.Content.Length) bytes"
        }
    } catch {
        Write-Error "  ✗ Frontend health check failed: $_"
    }
    
    Write-Host ""
}

# ─────────────────────────────────────────────────────────────────────────────
# 4. API Contract Tests (Manual PowerShell)
# ─────────────────────────────────────────────────────────────────────────────

if ($API -or $All) {
    Write-Info "[4/6] Running API contract tests..."
    
    $apiPassed = 0
    $apiFailed = 0
    
    # Test 1: GET /health
    try {
        $response = Invoke-WebRequest -Uri "http://localhost:5000/health" -Method GET -UseBasicParsing
        if ($response.StatusCode -eq 200) {
            Write-Success "  ✓ GET /health → 200"
            $apiPassed++
        }
    } catch {
        Write-Error "  ✗ GET /health → FAILED"
        $apiFailed++
    }
    
    # Test 2: GET /api/health
    try {
        $response = Invoke-WebRequest -Uri "http://localhost:5000/api/health" -Method GET -UseBasicParsing
        if ($response.StatusCode -eq 200) {
            Write-Success "  ✓ GET /api/health → 200"
            $apiPassed++
        }
    } catch {
        Write-Error "  ✗ GET /api/health → FAILED"
        $apiFailed++
    }
    
    # Test 3: GET /api/health/full
    try {
        $response = Invoke-WebRequest -Uri "http://localhost:5000/api/health/full" -Method GET -UseBasicParsing
        if ($response.StatusCode -eq 200) {
            Write-Success "  ✓ GET /api/health/full → 200"
            $apiPassed++
        }
    } catch {
        Write-Error "  ✗ GET /api/health/full → FAILED"
        $apiFailed++
    }
    
    # Test 4: POST /api/auth/sync-user (without token, expect 400 or 200)
    try {
        $body = @{
            email = "test@example.com"
            username = "testuser"
        } | ConvertTo-Json
        
        $response = Invoke-WebRequest -Uri "http://localhost:5000/api/auth/sync-user" -Method POST -Body $body -ContentType "application/json" -UseBasicParsing
        if ($response.StatusCode -eq 200 -or $response.StatusCode -eq 400) {
            Write-Success "  ✓ POST /api/auth/sync-user → $($response.StatusCode)"
            $apiPassed++
        }
    } catch {
        if ($_.Exception.Response.StatusCode.value__ -eq 400 -or $_.Exception.Response.StatusCode.value__ -eq 409) {
            Write-Success "  ✓ POST /api/auth/sync-user → $($_.Exception.Response.StatusCode.value__) (validation error expected)"
            $apiPassed++
        } else {
            Write-Error "  ✗ POST /api/auth/sync-user → FAILED"
            $apiFailed++
        }
    }
    
    Write-Host ""
    Write-Info "  API Tests: $apiPassed passed, $apiFailed failed"
    Write-Host ""
}

# ─────────────────────────────────────────────────────────────────────────────
# 5. Playwright E2E Tests
# ─────────────────────────────────────────────────────────────────────────────

if ($Tests -or $All) {
    Write-Info "[5/6] Running Playwright E2E tests..."
    
    # Check if Playwright is installed
    try {
        $playwrightVersion = npx playwright --version
        Write-Success "  ✓ Playwright installed"
    } catch {
        Write-Warning "  ⚠ Playwright not installed. Installing..."
        npm install --save-dev @playwright/test
        npx playwright install chromium
    }
    
    # Run tests
    Write-Host "  Executing test suite (this may take 30-60 seconds)..."
    Write-Host ""
    
    $env:BASE_URL = "http://localhost:8080"
    $env:API_URL = "http://localhost:5000"
    
    npx playwright test e2e/airisdrop-integration.spec.ts --reporter=list
    
    Write-Host ""
    if ($LASTEXITCODE -eq 0) {
        Write-Success "  ✓ All Playwright tests passed"
    } else {
        Write-Error "  ✗ Some tests failed. Check report above."
    }
    
    Write-Host ""
}

# ─────────────────────────────────────────────────────────────────────────────
# 6. Summary & Next Steps
# ─────────────────────────────────────────────────────────────────────────────

Write-Info "[6/6] Verification Summary"
Write-Host ""
Write-Host "Services Running:" -ForegroundColor Yellow
Write-Host "  Backend:  http://localhost:5000"
Write-Host "  Frontend: http://localhost:8080"
Write-Host ""
Write-Host "Quick Links:" -ForegroundColor Yellow
Write-Host "  Landing:  http://localhost:8080/landing.html"
Write-Host "  Login:    http://localhost:8080/login.html"
Write-Host "  Signup:   http://localhost:8080/signup.html"
Write-Host ""
Write-Host "Next Steps:" -ForegroundColor Yellow
Write-Host "  1. Test signup flow in browser"
Write-Host "  2. Update Firebase credentials in web/index.html (line ~148)"
Write-Host "  3. Read STAGING_VERIFICATION_GUIDE.md for detailed steps"
Write-Host "  4. Generate Playwright HTML report: npx playwright show-report"
Write-Host ""
Write-Success "═══════════════════════════════════════════════════════════════"
Write-Success "  Staging Verification Complete!"
Write-Success "═══════════════════════════════════════════════════════════════`n"
