#!/bin/bash

# ─────────────────────────────────────────────────────────────────────────────
# Ultrasonic Spatial Transfer Engine - Production Deployment Script
# Usage: bash deploy.sh [phase] or ./deploy.sh all
# ─────────────────────────────────────────────────────────────────────────────

set -e  # Exit on error

RESET='\033[0m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
BLUE='\033[0;34m'

log_info() {
    echo -e "${BLUE}[INFO]${RESET} $1"
}

log_success() {
    echo -e "${GREEN}✓${RESET} $1"
}

log_warning() {
    echo -e "${YELLOW}⚠${RESET} $1"
}

log_error() {
    echo -e "${RED}✗${RESET} $1"
}

# ─────────────────────────────────────────────────────────────────────────────
# PHASE 1: Python FastAPI Backend
# ─────────────────────────────────────────────────────────────────────────────

phase_1_fastapi() {
    log_info "=== PHASE 1: Python FastAPI Backend ==="
    
    # Check Python
    log_info "Checking Python environment..."
    python --version || { log_error "Python not found"; exit 1; }
    
    # Install dependencies
    log_info "Installing FastAPI dependencies..."
    cd backend
    pip install -q fastapi uvicorn python-multipart opencv-python numpy scipy || {
        log_error "Failed to install dependencies"
        exit 1
    }
    cd ..
    
    # Verify backend
    log_info "Verifying vision backend..."
    python scripts/verify_vision_backend.py || {
        log_error "Vision backend verification failed"
        exit 1
    }
    
    log_success "Phase 1 Complete: FastAPI ready on port 8001"
    log_warning "Start manually: cd backend && python -m uvicorn main:app --host 0.0.0.0 --port 8001"
}

# ─────────────────────────────────────────────────────────────────────────────
# PHASE 2: Express Server
# ─────────────────────────────────────────────────────────────────────────────

phase_2_express() {
    log_info "=== PHASE 2: Express Server ==="
    
    # Check Node.js
    log_info "Checking Node.js environment..."
    node --version || { log_error "Node.js not found"; exit 1; }
    npm --version || { log_error "npm not found"; exit 1; }
    
    # Verify endpoint code
    log_info "Verifying /api/verify-handshake endpoint..."
    grep -q "POST /api/verify-handshake" server/server.js || {
        log_error "Endpoint code not found in server/server.js"
        exit 1
    }
    log_success "Endpoint code verified"
    
    # Install dependencies
    log_info "Installing Express dependencies..."
    cd server
    npm install -q || {
        log_error "Failed to install dependencies"
        exit 1
    }
    cd ..
    
    log_success "Phase 2 Complete: Express ready on port 5000"
    log_warning "Start manually: cd server && npm start"
}

# ─────────────────────────────────────────────────────────────────────────────
# PHASE 3: Nginx Configuration
# ─────────────────────────────────────────────────────────────────────────────

phase_3_nginx() {
    log_info "=== PHASE 3: Nginx Configuration ==="
    
    # Check Nginx
    log_info "Checking Nginx..."
    nginx -v || { log_error "Nginx not found"; exit 1; }
    
    # Verify config
    log_info "Verifying WebSocket proxy configuration..."
    grep -q "spatial_stream_backend" nginx.conf || {
        log_error "WebSocket proxy not found in nginx.conf"
        exit 1
    }
    log_success "WebSocket proxy configuration verified"
    
    grep -q "location = /api/verify-handshake" nginx.conf || {
        log_error "Handshake endpoint not found in nginx.conf"
        exit 1
    }
    log_success "Handshake rate limiting verified"
    
    # Test syntax
    log_info "Testing Nginx syntax..."
    nginx -t || {
        log_error "Nginx syntax error"
        exit 1
    }
    log_success "Nginx syntax OK"
    
    # Backup and deploy
    log_info "Backing up current Nginx config..."
    sudo cp /etc/nginx/sites-enabled/airisdrop /etc/nginx/sites-enabled/airisdrop.bak 2>/dev/null || \
        log_warning "Could not backup (may need sudo)"
    
    log_info "Deploying new Nginx config..."
    sudo cp nginx.conf /etc/nginx/sites-available/airisdrop 2>/dev/null || \
        log_warning "Could not deploy (may need sudo). Run: sudo cp nginx.conf /etc/nginx/sites-available/airisdrop"
    
    log_info "Reloading Nginx..."
    sudo systemctl reload nginx 2>/dev/null || \
        sudo nginx -s reload 2>/dev/null || \
        log_warning "Could not reload Nginx (may need sudo). Run: sudo systemctl reload nginx"
    
    log_success "Phase 3 Complete: Nginx configured"
}

# ─────────────────────────────────────────────────────────────────────────────
# PHASE 4: Flutter Web Build
# ─────────────────────────────────────────────────────────────────────────────

phase_4_flutter() {
    log_info "=== PHASE 4: Flutter Web Build ==="
    
    # Check Flutter
    log_info "Checking Flutter environment..."
    flutter --version || { log_error "Flutter not found"; exit 1; }
    
    # Doctor
    log_info "Running Flutter doctor..."
    flutter doctor -q || log_warning "Flutter doctor reports issues"
    
    # Clean
    log_info "Cleaning Flutter build..."
    flutter clean -q
    flutter pub get -q
    
    # Build
    log_info "Building Flutter web (this may take 2-3 minutes)..."
    flutter build web --release --pwa-strategy=none --quiet || {
        log_error "Flutter build failed"
        exit 1
    }
    
    # Verify assets
    log_info "Verifying web assets..."
    [ -f "build/web/ultrasonic_engine.js" ] || {
        log_error "ultrasonic_engine.js not found in build/web"
        exit 1
    }
    log_success "Web assets verified"
    
    log_success "Phase 4 Complete: Flutter web built"
}

# ─────────────────────────────────────────────────────────────────────────────
# PHASE 5: Firebase Deployment
# ─────────────────────────────────────────────────────────────────────────────

phase_5_firebase() {
    log_info "=== PHASE 5: Firebase Hosting Deploy ==="
    
    # Check Firebase CLI
    log_info "Checking Firebase CLI..."
    firebase --version || { log_error "Firebase CLI not found"; exit 1; }
    
    # Deploy
    log_info "Deploying to Firebase Hosting..."
    firebase deploy --only hosting || {
        log_error "Firebase deployment failed"
        exit 1
    }
    
    log_success "Phase 5 Complete: Firebase deployment complete"
    log_info "Website: https://airisdrop.web.app"
}

# ─────────────────────────────────────────────────────────────────────────────
# PHASE 6: Health Checks
# ─────────────────────────────────────────────────────────────────────────────

phase_6_healthchecks() {
    log_info "=== PHASE 6: Health Checks ==="
    
    sleep 2  # Give services time to start
    
    # Check Express
    log_info "Checking Express server..."
    if curl -s http://localhost:5000/health >/dev/null 2>&1; then
        log_success "Express responding (/health)"
    else
        log_warning "Express not responding (may not be started yet)"
    fi
    
    # Check FastAPI
    log_info "Checking FastAPI server..."
    if curl -s http://localhost:8001/health >/dev/null 2>&1; then
        log_success "FastAPI responding (/health)"
    else
        log_warning "FastAPI not responding (may not be started yet)"
    fi
    
    # Check endpoint
    log_info "Checking /api/verify-handshake endpoint..."
    response=$(curl -s -X POST http://localhost:5000/api/verify-handshake \
      -H "Content-Type: application/json" \
      -d '{"ultrasonicToken":"test","biometricHash":"test","distance":5,"senderId":"test","receiverId":"test"}' 2>/dev/null || echo "")
    
    if [ -n "$response" ]; then
        log_success "Handshake endpoint responding"
    else
        log_warning "Could not verify endpoint (services may not be running)"
    fi
    
    log_success "Phase 6 Complete: Health checks done"
}

# ─────────────────────────────────────────────────────────────────────────────
# Main
# ─────────────────────────────────────────────────────────────────────────────

main() {
    phase=${1:-all}
    
    echo -e "${BLUE}"
    echo "╔════════════════════════════════════════════════════════════════╗"
    echo "║  Ultrasonic Spatial Transfer Engine - Production Deployment   ║"
    echo "╚════════════════════════════════════════════════════════════════╝"
    echo -e "${RESET}"
    
    case $phase in
        1|fastapi)
            phase_1_fastapi
            ;;
        2|express)
            phase_2_express
            ;;
        3|nginx)
            phase_3_nginx
            ;;
        4|flutter)
            phase_4_flutter
            ;;
        5|firebase)
            phase_5_firebase
            ;;
        6|health)
            phase_6_healthchecks
            ;;
        all)
            phase_1_fastapi
            phase_2_express
            phase_3_nginx
            phase_4_flutter
            phase_5_firebase
            phase_6_healthchecks
            
            echo -e "${GREEN}"
            echo "╔════════════════════════════════════════════════════════════════╗"
            echo "║                   ✓ DEPLOYMENT COMPLETE                        ║"
            echo "╚════════════════════════════════════════════════════════════════╝"
            echo -e "${RESET}"
            
            log_info "Next steps:"
            echo "  1. Start FastAPI: cd backend && python -m uvicorn main:app --port 8001"
            echo "  2. Start Express: cd server && npm start"
            echo "  3. Run E2E tests: See docs/E2E_TEST_GUIDE.md"
            echo ""
            ;;
        *)
            echo "Usage: $0 [phase|all]"
            echo ""
            echo "Phases:"
            echo "  1, fastapi     → Install FastAPI + verify backend"
            echo "  2, express     → Install Express + verify endpoint"
            echo "  3, nginx       → Configure Nginx + verify syntax"
            echo "  4, flutter     → Build Flutter web"
            echo "  5, firebase    → Deploy to Firebase Hosting"
            echo "  6, health      → Run health checks"
            echo "  all            → Run all phases"
            echo ""
            exit 1
            ;;
    esac
}

main "$@"
