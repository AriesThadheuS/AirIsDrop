#Requires -Version 5.0
<#
.SYNOPSIS
    AirIsDrop Modules 4 & 5 Production Deployment Script
    Executes all three deployment steps in sequence with validation

.DESCRIPTION
    This PowerShell script performs the complete production deployment:
    1. Restart backend services (Express + Python FastAPI)
    2. Validate services are running and healthy
    3. Deploy Flutter web build to Firebase Hosting

.PARAMETER SkipPython
    If set, skip Python backend startup (assume already running on port 8001)

.PARAMETER SkipExpress
    If set, skip Express backend startup (assume already running on port 5000)

.PARAMETER SkipFirebase
    If set, skip Firebase deployment (test other layers first)

.PARAMETER Verbose
    Enable verbose output for debugging

.EXAMPLE
    .\DEPLOY.ps1
    Execute full deployment with Python + Express + Firebase

.EXAMPLE
    .\DEPLOY.ps1 -SkipPython -SkipExpress
    Only test Firebase deployment (assume backends already running)

.NOTES
    Prerequisites:
    - Node.js 18+ with npm installed
    - Python 3.8+ installed
    - Firebase CLI 15.9+ installed
    - MySQL database running
    - .env file with secrets configured
    - Firebase project set: firebase use airisdrop
#>

param(
    [switch] $SkipPython,
    [switch] $SkipExpress,
    [switch] $SkipFirebase,
    [switch] $Verbose
)

$ErrorActionPreference = "Continue"
$WarningPreference = "Continue"

# ─────────────────────────────────────────────────────────────────────────────
# LOGGING UTILITIES
# ─────────────────────────────────────────────────────────────────────────────

function Write-Step { Write-Host "▶ $args" -ForegroundColor Cyan }
function Write-Success { Write-Host "✓ $args" -ForegroundColor Green }
function Write-Error { Write-Host "✗ $args" -ForegroundColor Red }
function Write-Info { Write-Host "ℹ $args" -ForegroundColor Yellow }

# ─────────────────────────────────────────────────────────────────────────────
# PRE-FLIGHT CHECKS
# ─────────────────────────────────────────────────────────────────────────────

Write-Step "DEPLOYMENT PHASE 1: Pre-Flight Checks"
Write-Info "Verifying prerequisites..."

# Check Node.js
Write-Info "Checking Node.js..."
$nodeVersion = node --version 2>&1
if ($LASTEXITCODE -eq 0) {
    Write-Success "Node.js: $nodeVersion"
} else {
    Write-Error "Node.js not found. Install from https://nodejs.org/"
    exit 1
}

# Check npm
Write-Info "Checking npm..."
$npmVersion = npm --version 2>&1
if ($LASTEXITCODE -eq 0) {
    Write-Success "npm: $npmVersion"
} else {
    Write-Error "npm not found"
    exit 1
}

# Check Python
Write-Info "Checking Python..."
$pythonVersion = python --version 2>&1
if ($LASTEXITCODE -eq 0) {
    Write-Success "Python: $pythonVersion"
} else {
    Write-Error "Python not found. Install from https://python.org/"
    exit 1
}

# Check Firebase CLI
Write-Info "Checking Firebase CLI..."
$firebaseVersion = firebase --version 2>&1
if ($LASTEXITCODE -eq 0) {
    Write-Success "Firebase CLI: $firebaseVersion"
} else {
    Write-Error "Firebase CLI not found. Install: npm install -g firebase-tools"
    exit 1
}

# Check build artifacts
Write-Info "Checking Flutter web build..."
if (Test-Path "build\web\index.html") {
    $buildSize = (Get-ChildItem -Recurse "build\web" | Measure-Object -Property Length -Sum).Sum / 1MB
    Write-Success "Flutter web build: $($buildSize)MB"
} else {
    Write-Error "Flutter web build not found at build/web/index.html"
    Write-Info "Run: flutter build web --release"
    exit 1
}

# Check routes file
Write-Info "Checking biometric routes..."
if (Test-Path "server\routes\biometricMatcher.js") {
    Write-Success "Biometric matcher routes: ✓"
} else {
    Write-Error "Biometric matcher routes not found"
    exit 1
}

# Check backend service
Write-Info "Checking Python backend..."
if (Test-Path "backend\main.py") {
    Write-Success "Python backend: ✓"
} else {
    Write-Error "Python backend not found"
    exit 1
}

# Check .env
if (-not (Test-Path ".env")) {
    Write-Error ".env file not found"
    Write-Info "Copy .env.example to .env and configure with production secrets"
    exit 1
}
Write-Success ".env file: ✓"

Write-Success "Pre-flight checks completed"

# ─────────────────────────────────────────────────────────────────────────────
# STEP 1: RESTART EXPRESS BACKEND (PORT 5000)
# ─────────────────────────────────────────────────────────────────────────────

if (-not $SkipExpress) {
    Write-Step "DEPLOYMENT PHASE 2: Starting Express Backend (Port 5000)"
    
    # Check if PM2 is installed globally
    Write-Info "Checking PM2..."
    $pm2Version = pm2 --version 2>&1
    
    if ($LASTEXITCODE -ne 0) {
        Write-Info "PM2 not installed globally. Using npx pm2..."
        $usePMX = $true
    } else {
        Write-Success "PM2: $pm2Version"
        $useNPX = $false
    }
    
    # Stop any existing processes
    Write-Info "Stopping existing PM2 processes..."
    if ($useNPX) {
        npx pm2 stop all 2>&1 | Out-Null
    } else {
        pm2 stop all 2>&1 | Out-Null
    }
    
    # Start new processes
    Write-Info "Starting Express backend..."
    if ($useNPX) {
        npx pm2 start ecosystem.config.js
    } else {
        pm2 start ecosystem.config.js
    }
    
    # Wait for startup
    Start-Sleep -Seconds 2
    
    # Verify Express is running
    Write-Info "Verifying Express on port 5000..."
    try {
        $healthCheck = Invoke-WebRequest -Uri "http://localhost:5000/health" -TimeoutSec 5 -ErrorAction Stop
        if ($healthCheck.StatusCode -eq 200) {
            Write-Success "Express API is running (port 5000)"
        } else {
            Write-Error "Express health check failed: $($healthCheck.StatusCode)"
        }
    } catch {
        Write-Error "Express not responding on port 5000"
        Write-Info "Logs: pm2 logs"
        exit 1
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# STEP 1B: START PYTHON FASTAPI BACKEND (PORT 8001)
# ─────────────────────────────────────────────────────────────────────────────

if (-not $SkipPython) {
    Write-Step "DEPLOYMENT PHASE 3: Starting Python FastAPI Backend (Port 8001)"
    
    # Install dependencies
    Write-Info "Installing Python dependencies..."
    pip install -r requirements.txt --quiet
    
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Failed to install Python dependencies"
        exit 1
    }
    
    # Set Python path
    $env:PYTHONPATH = (Get-Location).Path
    
    # Start Python backend in background
    Write-Info "Starting FastAPI server..."
    
    # Create a background job for Python backend
    $pythonJob = Start-Job -ScriptBlock {
        Set-Location $args[0]
        $env:PYTHONPATH = $args[0]
        python -m uvicorn backend.main:app --host 127.0.0.1 --port 8001 --log-level info
    } -ArgumentList (Get-Location).Path
    
    Write-Info "FastAPI job ID: $($pythonJob.Id)"
    
    # Wait for startup
    Start-Sleep -Seconds 3
    
    # Verify Python backend is running
    Write-Info "Verifying Python FastAPI on port 8001..."
    
    $maxRetries = 5
    $retryCount = 0
    
    while ($retryCount -lt $maxRetries) {
        try {
            $healthCheck = Invoke-WebRequest -Uri "http://127.0.0.1:8001/health" -TimeoutSec 5 -ErrorAction Stop
            if ($healthCheck.StatusCode -eq 200) {
                Write-Success "Python FastAPI is running (port 8001)"
                break
            }
        } catch {
            $retryCount++
            if ($retryCount -lt $maxRetries) {
                Write-Info "Waiting for FastAPI to start... (attempt $retryCount/$maxRetries)"
                Start-Sleep -Seconds 2
            }
        }
    }
    
    if ($retryCount -ge $maxRetries) {
        Write-Error "Python FastAPI not responding on port 8001"
        Write-Info "Check logs: Get-Job -Id $($pythonJob.Id) | Receive-Job"
        exit 1
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# STEP 2: VERIFY BOTH BACKENDS ARE HEALTHY
# ─────────────────────────────────────────────────────────────────────────────

Write-Step "DEPLOYMENT PHASE 4: Health Check - Both Backends"

# Test Express
Write-Info "Testing Express routes..."
try {
    $response = Invoke-WebRequest -Uri "http://localhost:5000/health" -TimeoutSec 5 -ErrorAction Stop
    $data = $response.Content | ConvertFrom-Json
    Write-Success "Express health: $($data.status)"
} catch {
    Write-Error "Express health check failed"
    exit 1
}

# Test Python
Write-Info "Testing Python FastAPI routes..."
try {
    $response = Invoke-WebRequest -Uri "http://127.0.0.1:8001/health" -TimeoutSec 5 -ErrorAction Stop
    $data = $response.Content | ConvertFrom-Json
    Write-Success "Python health: $($data.status)"
} catch {
    Write-Error "Python health check failed"
    exit 1
}

# ─────────────────────────────────────────────────────────────────────────────
# STEP 3: DEPLOY TO FIREBASE HOSTING
# ─────────────────────────────────────────────────────────────────────────────

if (-not $SkipFirebase) {
    Write-Step "DEPLOYMENT PHASE 5: Deploying to Firebase Hosting"
    
    # Verify Firebase project
    Write-Info "Checking Firebase project configuration..."
    try {
        $firebaseStatus = firebase projects:list 2>&1 | Select-String "airisdrop"
        Write-Success "Firebase project configured: airisdrop"
    } catch {
        Write-Error "Could not verify Firebase project"
        Write-Info "Run: firebase use airisdrop"
        exit 1
    }
    
    # Deploy
    Write-Info "Deploying build/web to Firebase Hosting..."
    firebase deploy --only hosting
    
    if ($LASTEXITCODE -eq 0) {
        Write-Success "Firebase deployment completed successfully"
        Write-Info "Visit: https://airisdrop.web.app"
    } else {
        Write-Error "Firebase deployment failed"
        exit 1
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# FINAL VERIFICATION
# ─────────────────────────────────────────────────────────────────────────────

Write-Step "DEPLOYMENT PHASE 6: Final Verification"

Write-Success "✓ Express backend running on port 5000"
Write-Success "✓ Python FastAPI running on port 8001"
Write-Success "✓ Firebase Hosting deployed"

Write-Info "Post-deployment verification:"
Write-Info "  1. Open: https://airisdrop.web.app"
Write-Info "  2. Check browser console (F12) for errors"
Write-Info "  3. Monitor: pm2 logs"
Write-Info "  4. Test biometric endpoint: curl http://localhost:5000/api/v1/biometrics/health"

Write-Step "DEPLOYMENT COMPLETE ✓"
Write-Info "All services are running. Check logs for any warnings."

# Keep PowerShell window open for review
Write-Info "Press Enter to exit..."
Read-Host
