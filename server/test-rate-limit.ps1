# Rate Limiter Test Script
# Tests authentication endpoint rate limiting (10 req/15min threshold)

Write-Host "=== AirIsDrop Rate Limiter Test ===" -ForegroundColor Cyan
Write-Host "Testing /api/auth/login endpoint (Limit: 10 requests per 15 minutes)" -ForegroundColor Yellow
Write-Host ""

$uri = "http://127.0.0.1:3000/api/auth/login"
$body = @{
    email = "test@example.com"
    password = "testpassword123"
} | ConvertTo-Json

$headers = @{
    "Content-Type" = "application/json"
}

$successCount = 0
$blockedCount = 0

# Send 12 requests to trigger rate limit
for ($i = 1; $i -le 12; $i++) {
    Write-Host "Request $i..." -NoNewline
    
    try {
        $response = Invoke-WebRequest -Uri $uri -Method POST -Body $body -Headers $headers -UseBasicParsing -ErrorAction Stop
        $successCount++
        Write-Host " [OK] Status: $($response.StatusCode)" -ForegroundColor Green
    } catch {
        if ($_.Exception.Response.StatusCode -eq 429) {
            $blockedCount++
            $errorBody = $_.ErrorDetails.Message | ConvertFrom-Json
            Write-Host " [BLOCKED] Status: 429" -ForegroundColor Red
            Write-Host "   Error: $($errorBody.error)" -ForegroundColor Yellow
            Write-Host "   Retry After: $($errorBody.retryAfter) seconds" -ForegroundColor Yellow
        } else {
            Write-Host " [FAIL] Status: $($_.Exception.Response.StatusCode)" -ForegroundColor Magenta
        }
    }
    
    Start-Sleep -Milliseconds 200
}

Write-Host ""
Write-Host "=== Test Results ===" -ForegroundColor Cyan
Write-Host "Successful Requests: $successCount" -ForegroundColor Green
Write-Host "Blocked Requests (429): $blockedCount" -ForegroundColor Red
Write-Host ""

if ($blockedCount -ge 2) {
    Write-Host "✅ Rate limiter is WORKING correctly!" -ForegroundColor Green
    Write-Host "   Expected behavior: First 10 requests allowed, remaining blocked" -ForegroundColor Gray
} else {
    Write-Host "❌ Rate limiter may NOT be working!" -ForegroundColor Red
    Write-Host "   Expected at least 2 blocked requests (got $blockedCount)" -ForegroundColor Gray
}
