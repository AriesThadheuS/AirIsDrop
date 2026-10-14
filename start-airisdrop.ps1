# AirIsDrop Hybrid System Launcher
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "  AirIsDrop Hybrid Ecosystem Initializer  " -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan

# 1. Verify Java 21 & Start Backend
Write-Host "[1/3] Checking Spring Boot Backend on Port 8080..." -ForegroundColor Yellow
$portCheck = Get-NetTCPConnection -LocalPort 8080 -ErrorAction SilentlyContinue -ErrorVariable tcpErr

if ($portCheck) {
    Write-Host " -> Backend already active on Port 8080 (PID: $($portCheck.OwningProcess))" -ForegroundColor Green
} else {
    Write-Host " -> Starting Spring Boot Backend from D:\backend\backend..." -ForegroundColor Yellow
    Start-Process -FilePath "java" -ArgumentList "-jar -Dspring.datasource.url=jdbc:mysql://localhost:3306/air_is_drop?useSSL=true&allowPublicKeyRetrieval=true&serverTimezone=UTC -Dspring.datasource.username=root -Dspring.datasource.password=Aries@123 -Dspring.data.redis.host=localhost backend-1.0.0-SNAPSHOT.jar" -WorkingDirectory "D:\backend\backend\target" -NoNewWindow
    Start-Sleep -Seconds 10
}

# 2. Test CORS & Health Check
Write-Host "[2/3] Verifying Backend API Health & CORS..." -ForegroundColor Yellow
try {
    $headers = @{
        "Origin"="https://airisdrop.web.app"
        "Access-Control-Request-Method"="GET"
        "Access-Control-Request-Headers"="Authorization,Content-Type"
    }
    $response = Invoke-WebRequest -Uri "http://localhost:8080/api/v1/sessions/nearby" -Method OPTIONS -Headers $headers -UseBasicParsing -TimeoutSec 5
    Write-Host " -> CORS Check Passed: HTTP $($response.StatusCode)" -ForegroundColor Green
} catch {
    Write-Host " -> Warning: Backend endpoint did not respond cleanly yet (Port 8080 / daemon unavailable). Proceeding..." -ForegroundColor Red
}

# 3. Launch Frontend Development Server
Write-Host "[3/3] Starting React Frontend Server (D:\AirIsDrop)..." -ForegroundColor Yellow
Set-Location -Path "D:\AirIsDrop"
# Note: in production deploy, use `npm run preview` for built dist; here using `npm run dev` per spec
npm run dev
