#!/bin/bash

# Test CORS headers on /api/admin endpoints from Firebase Hosting origin
# Usage: bash scripts/test-cors-admin.sh [render-url]

RENDER_URL="${1:-https://airisdrop-1.onrender.com}"
FIREBASE_ORIGIN="https://airisdrop.web.app"

echo "Testing CORS headers on Admin Console endpoints"
echo "=================================================="
echo "Render Backend: $RENDER_URL"
echo "Firebase Origin: $FIREBASE_ORIGIN"
echo ""

# Function to test CORS preflight
test_cors_preflight() {
    local endpoint=$1
    local method=${2:-GET}
    
    echo "Testing: OPTIONS $endpoint"
    echo "Expected: Access-Control-Allow-Origin header present"
    
    curl -i -X OPTIONS "$RENDER_URL$endpoint" \
      -H "Origin: $FIREBASE_ORIGIN" \
      -H "Access-Control-Request-Method: $method" \
      -H "Access-Control-Request-Headers: Content-Type,Authorization,X-Admin-Debug-Token" \
      2>/dev/null | grep -E "^(HTTP|Access-Control-|Pragma|Cache-Control)"
    
    echo ""
}

# Test affected endpoints
test_cors_preflight "/api/admin/audit/events" "GET"
test_cors_preflight "/api/admin/audit/diagram-synthesize" "POST"
test_cors_preflight "/api/admin/gemini-pool/slots" "POST"
test_cors_preflight "/api/admin/agent/history" "GET"
test_cors_preflight "/api/admin/deploy/status" "GET"
test_cors_preflight "/api/admin/audit/frontend" "GET"

echo "✓ Test complete. Check for Access-Control-Allow-Origin in all responses."
