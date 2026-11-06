[CmdletBinding()]
param (
    [string]$TargetUrl = "https://airisdrop.web.app",
    [string]$MetricsUrl = "http://localhost:3000/metrics",
    [int]$DurationMinutes = 5
)

$ErrorActionPreference = "Continue"
Write-Host "====================================================" -ForegroundColor Cyan
Write-Host "AirIsDrop Post-Cutover Verification (PowerShell)" -ForegroundColor Cyan
Write-Host "Target Endpoint : $TargetUrl" -ForegroundColor Yellow
Write-Host "Metrics Endpoint: $MetricsUrl" -ForegroundColor Yellow
Write-Host "Duration        : $DurationMinutes minutes" -ForegroundColor Yellow
Write-Host "====================================================" -ForegroundColor Cyan

$startTime = Get-Date
$endTime = $startTime.AddMinutes($DurationMinutes)
$passCount = 0
$failCount = 0

# --- Check 1: Health and Security Headers ---
Write-Host "" -ForegroundColor Green
Write-Host "[1/3] Verifying Security Headers and HTTP Status..." -ForegroundColor Green
try {
    $resp = Invoke-WebRequest -Uri $TargetUrl -Method Head -UseBasicParsing
    Write-Host "  [PASS] Status Code: $($resp.StatusCode)" -ForegroundColor Green
    
    $headers = @("Strict-Transport-Security", "Content-Security-Policy", "X-Frame-Options", "X-Content-Type-Options")
    foreach ($h in $headers) {
        if ($resp.Headers[$h]) {
            Write-Host "  [PASS] Header $($h): $($resp.Headers[$h])" -ForegroundColor Green
            $passCount++
        }
        else {
            Write-Host "  [WARN] Missing Security Header: $($h)" -ForegroundColor Yellow
        }
    }
}
catch {
    Write-Host "  [FAIL] Failed to reach target $TargetUrl : $_" -ForegroundColor Red
    $failCount++
}

# --- Check 2: API Health Check ---
Write-Host "" -ForegroundColor Green
Write-Host "[2/3] Verifying Signaling Server Health Endpoint..." -ForegroundColor Green
try {
    $health = Invoke-RestMethod -Uri "http://localhost:3000/health" -Method Get -TimeoutSec 5
    Write-Host "  [PASS] API Health Response: $($health | ConvertTo-Json -Compress)" -ForegroundColor Green
    $passCount++
}
catch {
    Write-Host "  [WARN] Local health endpoint unreached (dry-run mode)" -ForegroundColor Yellow
}

# --- Check 3: Latency Sampling Loop ---
Write-Host "" -ForegroundColor Green
Write-Host "[3/3] Sampling P99 Latency and Success Rates..." -ForegroundColor Green
$samples = @()

while ((Get-Date) -lt $endTime) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        $res = Invoke-WebRequest -Uri $TargetUrl -Method Get -UseBasicParsing -TimeoutSec 5
        $sw.Stop()
        $latencyMs = $sw.ElapsedMilliseconds
        $samples += $latencyMs
        Write-Host "  -> Sample: $($latencyMs)ms (HTTP $($res.StatusCode))" -ForegroundColor Gray
        $passCount++
    }
    catch {
        $sw.Stop()
        Write-Host "  -> Sample Failed: $($sw.ElapsedMilliseconds)ms" -ForegroundColor Red
        $failCount++
    }
    Start-Sleep -Seconds 10
}

# --- Final Audit Summary ---
Write-Host ""
if ($samples.Count -gt 0) {
    $sorted = $samples | Sort-Object
    $p90Index = [Math]::Floor($sorted.Count * 0.90)
    $p99Index = [Math]::Floor($sorted.Count * 0.99)
    $p90 = $sorted[$p90Index]
    $p99 = $sorted[$p99Index]
    $avgLatency = ($samples | Measure-Object -Average).Average
    $minLatency = ($samples | Measure-Object -Minimum).Minimum
    $maxLatency = ($samples | Measure-Object -Maximum).Maximum

    Write-Host "====================================================" -ForegroundColor Cyan
    Write-Host "Verification Test Results:" -ForegroundColor Cyan
    Write-Host "Total Samples   : $($samples.Count)" -ForegroundColor White
    Write-Host "Min Latency     : ${minLatency}ms" -ForegroundColor White
    Write-Host "Avg Latency     : $([Math]::Round($avgLatency, 2))ms" -ForegroundColor White
    Write-Host "P90 Latency     : ${p90}ms" -ForegroundColor White
    Write-Host "P99 Latency     : ${p99}ms" -ForegroundColor White
    Write-Host "Max Latency     : ${maxLatency}ms" -ForegroundColor White
    Write-Host "Pass/Fail Count : $passCount / $failCount" -ForegroundColor White
    
    if ($p99 -lt 500) {
        Write-Host "STATUS: PASS - P99 is less than 500ms target" -ForegroundColor Green
    }
    elseif ($p99 -lt 800) {
        Write-Host "STATUS: WARNING - P99 within acceptable range 500-800ms" -ForegroundColor Yellow
    }
    else {
        Write-Host "STATUS: FAIL - P99 exceeded 800ms critical threshold" -ForegroundColor Red
    }
    Write-Host "====================================================" -ForegroundColor Cyan
}
else {
    Write-Host "ERROR: No samples collected" -ForegroundColor Red
}
