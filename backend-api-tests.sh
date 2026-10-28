#!/bin/bash

# ─────────────────────────────────────────────────────────────────────────────
# AirIsDrop Backend API Contract Validation Tests
# ─────────────────────────────────────────────────────────────────────────────
#
# Usage:
#   bash backend-api-tests.sh [BASE_URL] [JWT_TOKEN]
#
# Example (local):
#   bash backend-api-tests.sh http://localhost:5000
#
# Example (with Firebase token):
#   bash backend-api-tests.sh http://localhost:5000 "eyJhbGciOi..."
#
# ─────────────────────────────────────────────────────────────────────────────

set -e

# Configuration
BASE_URL="${1:-http://localhost:5000}"
JWT_TOKEN="${2:-}"
FIREBASE_ID_TOKEN="${3:-}"

# Color codes
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Test counters
PASSED=0
FAILED=0

# ─────────────────────────────────────────────────────────────────────────────
# Helper functions
# ─────────────────────────────────────────────────────────────────────────────

test_endpoint() {
    local name="$1"
    local method="$2"
    local path="$3"
    local body="$4"
    local expected_status="$5"
    local auth_header="${6:-}"

    echo -e "\n${BLUE}TEST:${NC} ${name}"
    echo "  ${method} ${path}"

    local cmd="curl -s -w '\n%{http_code}' -X ${method} '${BASE_URL}${path}'"

    if [ -n "${auth_header}" ]; then
        cmd="${cmd} -H 'Authorization: Bearer ${auth_header}'"
    fi

    cmd="${cmd} -H 'Content-Type: application/json'"

    if [ -n "${body}" ] && [ "${method}" != "GET" ] && [ "${method}" != "HEAD" ]; then
        cmd="${cmd} -d '${body}'"
    fi

    local response=$(eval "$cmd")
    local http_code=$(echo "$response" | tail -n 1)
    local body=$(echo "$response" | head -n -1)

    echo "  Status: ${http_code}"

    if [ "${http_code}" == "${expected_status}" ]; then
        echo -e "  ${GREEN}✓ PASS${NC}"
        ((PASSED++))
        echo "  Response: ${body:0:100}..."
    else
        echo -e "  ${RED}✗ FAIL${NC} (expected ${expected_status})"
        ((FAILED++))
        echo "  Response: ${body}"
    fi
}

# ─────────────────────────────────────────────────────────────────────────────
# Health Checks
# ─────────────────────────────────────────────────────────────────────────────

echo -e "${YELLOW}=== Phase 1: Health & Connectivity ===${NC}"

test_endpoint "Health Check" "GET" "/health" "" "200"
test_endpoint "API Health" "GET" "/api/health" "" "200"
test_endpoint "Full Health" "GET" "/api/health/full" "" "200"

# ─────────────────────────────────────────────────────────────────────────────
# Authentication Endpoints
# ─────────────────────────────────────────────────────────────────────────────

echo -e "\n${YELLOW}=== Phase 2: Authentication ===${NC}"

# Test sync endpoint (requires Firebase ID token)
if [ -n "${FIREBASE_ID_TOKEN}" ]; then
    test_endpoint "Auth Sync (with token)" "POST" "/api/auth/sync" \
        '{"email":"test@example.com","uid":"test-uid"}' \
        "200" "${FIREBASE_ID_TOKEN}"
else
    echo -e "${YELLOW}⚠ Skipping auth tests (no Firebase token provided)${NC}"
fi

# Test logout without auth (should fail)
test_endpoint "Logout (no auth)" "POST" "/api/logout" "" "401"

# ─────────────────────────────────────────────────────────────────────────────
# Biometrics Endpoints
# ─────────────────────────────────────────────────────────────────────────────

echo -e "\n${YELLOW}=== Phase 3: Biometrics API ===${NC}"

# Create registration session
test_endpoint "Create Biometric Session" "POST" "/api/v1/biometrics/create-session" \
    '{"userId":"test-user","chirality":"LEFT","deviceInfo":{"os":"web"}}' \
    "200"

# Register step 1 (open hand)
test_endpoint "Register Step 1 (Open Hand)" "POST" "/api/v1/biometrics/register-step-1" \
    '{"sessionId":"reg_test","userId":"test-user","landmarks":[0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8,0.9,1.0,1.1,1.2,1.3,1.4,1.5,1.6,1.7,1.8,1.9,2.0,2.1]}' \
    "200"

# Verify gesture (no auth required)
test_endpoint "Verify Gesture" "POST" "/api/v1/biometrics/verify-gesture" \
    '{"userId":"test-user","landmarks":[0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8,0.9,1.0,1.1,1.2,1.3,1.4,1.5,1.6,1.7,1.8,1.9,2.0,2.1]}' \
    "200"

# Get status
test_endpoint "Get Biometrics Status" "GET" "/api/v1/biometrics/status/test-user" "" "200"

# ─────────────────────────────────────────────────────────────────────────────
# Spatial Transfer Endpoints
# ─────────────────────────────────────────────────────────────────────────────

echo -e "\n${YELLOW}=== Phase 4: Spatial Transfer API ===${NC}"

# Health check for spatial service
test_endpoint "Spatial Service Health" "GET" "/api/spatial/health" "" "200"

# Get session status (for non-existent session, should return 404 or empty)
test_endpoint "Get Session Status" "GET" "/api/spatial/session/nonexistent" "" "404"

# ─────────────────────────────────────────────────────────────────────────────
# Error Handling
# ─────────────────────────────────────────────────────────────────────────────

echo -e "\n${YELLOW}=== Phase 5: Error Handling ===${NC}"

test_endpoint "404 Not Found" "GET" "/api/nonexistent-endpoint" "" "404"
test_endpoint "Invalid JSON" "POST" "/api/v1/biometrics/create-session" \
    "not valid json" "400"
test_endpoint "Missing Required Params" "POST" "/api/v1/biometrics/create-session" \
    '{"chirality":"LEFT"}' "400"

# ─────────────────────────────────────────────────────────────────────────────
# Summary
# ─────────────────────────────────────────────────────────────────────────────

echo -e "\n${YELLOW}=== Test Summary ===${NC}"
TOTAL=$((PASSED + FAILED))
echo -e "Total: ${TOTAL} | ${GREEN}Passed: ${PASSED}${NC} | ${RED}Failed: ${FAILED}${NC}"

if [ ${FAILED} -eq 0 ]; then
    echo -e "${GREEN}✓ All tests passed!${NC}"
    exit 0
else
    echo -e "${RED}✗ Some tests failed. Review the output above.${NC}"
    exit 1
fi
