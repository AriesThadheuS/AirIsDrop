# Chaos Engineering Test Suite Runner
# Purpose: Execute adversarial and load tests for 100K concurrent user simulation
# Usage: .\run-chaos-tests.ps1 -Mode [quick|full|load-only|ui|vision|ftp]

param(
    [Parameter(Position=0)]
    [ValidateSet("quick", "full", "load-only", "ui", "vision", "ftp", "help")]
    [string]$Mode = "quick",
    
    [switch]$NoReport = $false
)

$ErrorActionPreference = "Stop"
$StartTime = Get-Date

# Colors for output
$Success = "Green"
$Warning = "Yellow"
$Error = "Red"
$Info = "Cyan"

function Write-Header {
    param([string]$Message)
    Write-Host "`n" -ForegroundColor $Info
    Write-Host ("=" * 80) -ForegroundColor $Info
    Write-Host $Message -ForegroundColor $Info
    Write-Host ("=" * 80) -ForegroundColor $Info
}

function Write-Status {
    param([string]$Message, [string]$Color = "White")
    $timestamp = Get-Date -Format "HH:mm:ss"
    Write-Host "[$timestamp] $Message" -ForegroundColor $Color
}

function Check-Prerequisites {
    Write-Header "CHECKING PREREQUISITES"
    
    # Check Node.js
    Write-Status "Checking Node.js..." $Info
    try {
        $nodeVersion = & node --version
        Write-Status "✓ Node.js: $nodeVersion" $Success
    }
    catch {
        Write-Status "✗ Node.js not found. Please install Node.js 18+." $Error
        exit 1
    }
    
    # Check npm
    Write-Status "Checking npm..." $Info
    try {
        $npmVersion = & npm --version
        Write-Status "✓ npm: $npmVersion" $Success
    }
    catch {
        Write-Status "✗ npm not found." $Error
        exit 1
    }
    
    # Check K6 (for load testing)
    if ($Mode -eq "full" -or $Mode -eq "load-only") {
        Write-Status "Checking K6..." $Info
        try {
            $k6Version = & k6 version
            Write-Status "✓ K6: $k6Version" $Success
        }
        catch {
            Write-Status "⚠ K6 not found. Install from https://k6.io/" $Warning
            Write-Status "  Windows (Chocolatey): choco install k6" $Warning
            if ($Mode -eq "load-only") {
                exit 1
            }
        }
    }
    
    # Check test directories
    Write-Status "Checking test directories..." $Info
    $testDirs = @("test/adversarial", "test/load")
    foreach ($dir in $testDirs) {
        if (Test-Path $dir) {
            Write-Status "✓ $dir exists" $Success
        }
        else {
            Write-Status "✗ $dir not found" $Error
            exit 1
        }
    }
    
    # Check node_modules
    if (-not (Test-Path "node_modules")) {
        Write-Status "⚠ node_modules not found. Running npm install..." $Warning
        & npm install
        Write-Status "✓ Dependencies installed" $Success
    }
}

function Run-UIBreak {
    Write-Header "RUNNING UI NAVIGATION STRESS TEST"
    Write-Status "Testing rapid viewport changes, modal cycling, FPS under load..." $Info
    
    & npm run test:ui-break
    
    if ($LASTEXITCODE -eq 0) {
        Write-Status "✓ UI Break test PASSED" $Success
        Write-Status "  Report: test-results/ui-break.html" $Info
        return $true
    }
    else {
        Write-Status "✗ UI Break test FAILED" $Error
        return $false
    }
}

function Run-VisionBreak {
    Write-Header "RUNNING VISION PRECISION STRESS TEST"
    Write-Status "Testing micro-jitter, false positives, Kalman stability..." $Info
    
    & npm run test:vision-break
    
    if ($LASTEXITCODE -eq 0) {
        Write-Status "✓ Vision Break test PASSED" $Success
        Write-Status "  Report: test-results/vision-break.html" $Info
        return $true
    }
    else {
        Write-Status "✗ Vision Break test FAILED" $Error
        return $false
    }
}

function Run-FTPBreak {
    Write-Header "RUNNING FTP LOGIC STRESS TEST"
    Write-Status "Testing out-of-order chunks, duplicates, bit-rot recovery..." $Info
    
    & npm run test:ftp-break
    
    if ($LASTEXITCODE -eq 0) {
        Write-Status "✓ FTP Break test PASSED" $Success
        Write-Status "  Report: test-results/ftp-break.html" $Info
        return $true
    }
    else {
        Write-Status "✗ FTP Break test FAILED" $Error
        return $false
    }
}

function Run-Load100K {
    Write-Header "RUNNING 100K CONCURRENT LOAD SIMULATION"
    Write-Status "Simulating 1K -> 10K -> 50K -> 100K VUs..." $Info
    Write-Status "This may take 20-30 minutes depending on your system." $Warning
    
    $continueAnyway = Read-Host "Continue? (y/n)"
    if ($continueAnyway -ne "y") {
        Write-Status "⊘ Load test skipped" $Warning
        return $false
    }
    
    & npm run load:100k
    
    if ($LASTEXITCODE -eq 0) {
        Write-Status "✓ Load 100K test COMPLETED" $Success
        Write-Status "  Report: test-results/load_report.html" $Info
        return $true
    }
    else {
        Write-Status "⚠ Load 100K test COMPLETED WITH ISSUES" $Warning
        return $false
    }
}

function Show-Help {
    @"
╔════════════════════════════════════════════════════════════════════════════╗
║        CHAOS ENGINEERING TEST SUITE - 100K CONCURRENT USER SIMULATION       ║
╚════════════════════════════════════════════════════════════════════════════╝

USAGE:
  .\run-chaos-tests.ps1 [Mode] [Options]

MODES:
  quick       (default) Run UI + Vision + FTP tests (15-20 min)
  full        Run all tests including 100K load (60-90 min)
  load-only   Run only 100K concurrent load test (20-30 min)
  ui          Run only UI Navigation Stress test (3-5 min)
  vision      Run only Vision Precision test (5-7 min)
  ftp         Run only FTP Logic test (4-6 min)
  help        Show this help message

OPTIONS:
  -NoReport   Skip opening reports after completion

EXAMPLES:
  .\run-chaos-tests.ps1 quick
  .\run-chaos-tests.ps1 full
  .\run-chaos-tests.ps1 load-only
  .\run-chaos-tests.ps1 ui -NoReport

QUICK START:
  1. Check prerequisites:     .\run-chaos-tests.ps1 -Mode quick
  2. Review results in:       test-results/
  3. Full suite:              .\run-chaos-tests.ps1 -Mode full

EXPECTED BREAKING POINTS:
  WebSocket Stable:     < 82,000 VUs
  DB Pool Exhaustion:   ~ 85,000 VUs
  Memory Peak:          4.2 GB at 95K+ VUs
  CPU Saturation:       > 95% at 100K VUs
  Critical Failure:     88,000+ VUs (5%+ error rate)

SUPPORT:
  Documentation: 100K_LOAD_BREAKING_POINT_GUIDE.md
  Test Files:    test/adversarial/ and test/load/

"@
}

function Generate-Summary {
    param([hashtable]$Results)
    
    Write-Header "TEST EXECUTION SUMMARY"
    
    Write-Status "Mode: $Mode" $Info
    Write-Status "Start: $StartTime" $Info
    Write-Status "End: $(Get-Date)" $Info
    Write-Status "Duration: $([int]((Get-Date) - $StartTime).TotalMinutes) minutes" $Info
    
    Write-Host "`nResults:" -ForegroundColor $Info
    foreach ($key in $Results.Keys) {
        $status = $Results[$key] ? "✓ PASS" : "✗ FAIL"
        $color = $Results[$key] ? $Success : $Error
        Write-Host "  $status - $key" -ForegroundColor $color
    }
    
    Write-Host "`nReports:" -ForegroundColor $Info
    if (Test-Path "test-results") {
        Get-ChildItem "test-results" -Filter "*.html" | ForEach-Object {
            Write-Host "  📊 $_" -ForegroundColor $Info
        }
    }
}

# Main execution
function Main {
    Write-Host "`n" -ForegroundColor $Info
    Write-Host "╔════════════════════════════════════════════════════════════╗" -ForegroundColor $Info
    Write-Host "║       AirIsDrop - Chaos Engineering Test Suite             ║" -ForegroundColor $Info
    Write-Host "║       100K Concurrent User Load Simulation                ║" -ForegroundColor $Info
    Write-Host "╚════════════════════════════════════════════════════════════╝" -ForegroundColor $Info
    
    if ($Mode -eq "help") {
        Show-Help
        return
    }
    
    Check-Prerequisites
    
    $results = @{}
    
    switch ($Mode) {
        "quick" {
            $results["UI Navigation Break"] = Run-UIBreak
            $results["Vision Precision Break"] = Run-VisionBreak
            $results["FTP Logic Break"] = Run-FTPBreak
        }
        "full" {
            $results["UI Navigation Break"] = Run-UIBreak
            $results["Vision Precision Break"] = Run-VisionBreak
            $results["FTP Logic Break"] = Run-FTPBreak
            $results["100K Load Simulation"] = Run-Load100K
        }
        "load-only" {
            $results["100K Load Simulation"] = Run-Load100K
        }
        "ui" {
            $results["UI Navigation Break"] = Run-UIBreak
        }
        "vision" {
            $results["Vision Precision Break"] = Run-VisionBreak
        }
        "ftp" {
            $results["FTP Logic Break"] = Run-FTPBreak
        }
    }
    
    Generate-Summary -Results $results
    
    Write-Host "`n📖 Full Guide: 100K_LOAD_BREAKING_POINT_GUIDE.md`n" -ForegroundColor $Info
}

Main
