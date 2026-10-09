#!/bin/bash

# ═══════════════════════════════════════════════════════════════════════════
# CHAOS ENGINEERING TEST SUITE - ONE-COMMAND EXECUTION
# ═══════════════════════════════════════════════════════════════════════════
#
# Usage:
#   ./run-chaos-tests.sh              # Run all tests with defaults
#   ./run-chaos-tests.sh quick        # Quick test (5 min total)
#   ./run-chaos-tests.sh full         # Full test (45 min total)
#   ./run-chaos-tests.sh ui           # UI tests only
#   ./run-chaos-tests.sh vision       # Vision tests only
#   ./run-chaos-tests.sh ftp          # FTP tests only
#   ./run-chaos-tests.sh load         # Load tests only

set -e  # Exit on error

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Configuration
TEST_MODE="${1:-quick}"
RESULTS_DIR="test-results"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
LOG_FILE="$RESULTS_DIR/chaos-test-$TIMESTAMP.log"

# Ensure results directory exists
mkdir -p "$RESULTS_DIR"

echo -e "${BLUE}╔════════════════════════════════════════════════════════════════════╗${NC}"
echo -e "${BLUE}║         🔥 CHAOS ENGINEERING TEST SUITE - EXECUTION 🔥           ║${NC}"
echo -e "${BLUE}╚════════════════════════════════════════════════════════════════════╝${NC}"
echo ""
echo -e "${YELLOW}Mode: ${GREEN}${TEST_MODE}${NC}"
echo -e "${YELLOW}Results: ${GREEN}${RESULTS_DIR}/${NC}"
echo -e "${YELLOW}Log: ${GREEN}${LOG_FILE}${NC}"
echo ""

# Function to print section header
print_header() {
    echo -e "\n${BLUE}═══════════════════════════════════════════════════════════════════${NC}"
    echo -e "${GREEN}► $1${NC}"
    echo -e "${BLUE}═══════════════════════════════════════════════════════════════════${NC}"
}

# Function to run test and log
run_test() {
    local test_name=$1
    local command=$2
    local timeout=${3:-300}  # Default 5 minutes
    
    print_header "$test_name"
    
    if timeout $timeout bash -c "$command" >> "$LOG_FILE" 2>&1; then
        echo -e "${GREEN}✓ $test_name completed successfully${NC}"
        return 0
    else
        local exit_code=$?
        echo -e "${RED}✗ $test_name failed (exit code: $exit_code)${NC}"
        return $exit_code
    fi
}

# Verify dependencies
check_dependencies() {
    print_header "Checking Dependencies"
    
    local missing=0
    
    if ! command -v node &> /dev/null; then
        echo -e "${RED}✗ Node.js not found${NC}"
        missing=1
    else
        echo -e "${GREEN}✓ Node.js: $(node --version)${NC}"
    fi
    
    if ! command -v npx &> /dev/null; then
        echo -e "${RED}✗ npm not found${NC}"
        missing=1
    else
        echo -e "${GREEN}✓ npm: $(npm --version)${NC}"
    fi
    
    if ! command -v k6 &> /dev/null; then
        echo -e "${YELLOW}⚠ K6 not found (required for load tests)${NC}"
        if [[ "$TEST_MODE" == "full" ]] || [[ "$TEST_MODE" == "load" ]]; then
            echo -e "${YELLOW}  Install: brew install k6 (macOS) or https://github.com/grafana/k6/releases${NC}"
            missing=1
        fi
    else
        echo -e "${GREEN}✓ K6: $(k6 version)${NC}"
    fi
    
    if [ $missing -eq 1 ]; then
        echo -e "${RED}✗ Missing dependencies. Please install and try again.${NC}"
        exit 1
    fi
    
    echo -e "${GREEN}✓ All dependencies found${NC}"
}

# Run tests based on mode
run_tests() {
    local failed_tests=()
    
    case "$TEST_MODE" in
        quick)
            echo -e "\n${YELLOW}Quick Test Mode (5 minutes)${NC}"
            run_test "UI Navigation Break" \
                "npx playwright test test/adversarial/ui_navigation_break.ts --reporter=html=$RESULTS_DIR/ui-break-$TIMESTAMP.html --reporter=list" \
                120 || failed_tests+=("UI Navigation")
            ;;
        
        full)
            echo -e "\n${YELLOW}Full Test Mode (45 minutes)${NC}"
            run_test "UI Navigation Break" \
                "npx playwright test test/adversarial/ui_navigation_break.ts --reporter=html=$RESULTS_DIR/ui-break-$TIMESTAMP.html --reporter=list" \
                300 || failed_tests+=("UI Navigation")
            
            run_test "Vision Precision Break" \
                "npx playwright test test/adversarial/vision_precision_break.ts --reporter=html=$RESULTS_DIR/vision-break-$TIMESTAMP.html --reporter=list" \
                600 || failed_tests+=("Vision Precision")
            
            run_test "FTP Logic Break" \
                "npx playwright test test/adversarial/ftp_logic_break.ts --reporter=html=$RESULTS_DIR/ftp-break-$TIMESTAMP.html --reporter=list" \
                180 || failed_tests+=("FTP Logic")
            
            run_test "100K Load Simulation" \
                "k6 run --out=json=$RESULTS_DIR/load-results-$TIMESTAMP.json test/load/load_100k_cluster_simulation.ts" \
                600 || failed_tests+=("Load Test")
            ;;
        
        ui)
            run_test "UI Navigation Break" \
                "npx playwright test test/adversarial/ui_navigation_break.ts --reporter=html=$RESULTS_DIR/ui-break-$TIMESTAMP.html --reporter=list" \
                300 || failed_tests+=("UI Navigation")
            ;;
        
        vision)
            run_test "Vision Precision Break" \
                "npx playwright test test/adversarial/vision_precision_break.ts --reporter=html=$RESULTS_DIR/vision-break-$TIMESTAMP.html --reporter=list" \
                600 || failed_tests+=("Vision Precision")
            ;;
        
        ftp)
            run_test "FTP Logic Break" \
                "npx playwright test test/adversarial/ftp_logic_break.ts --reporter=html=$RESULTS_DIR/ftp-break-$TIMESTAMP.html --reporter=list" \
                180 || failed_tests+=("FTP Logic")
            ;;
        
        load)
            if ! command -v k6 &> /dev/null; then
                echo -e "${RED}K6 not installed. Install and try again.${NC}"
                exit 1
            fi
            run_test "100K Load Simulation" \
                "k6 run --out=json=$RESULTS_DIR/load-results-$TIMESTAMP.json test/load/load_100k_cluster_simulation.ts" \
                600 || failed_tests+=("Load Test")
            ;;
        
        *)
            echo -e "${RED}Unknown mode: $TEST_MODE${NC}"
            echo "Valid modes: quick, full, ui, vision, ftp, load"
            exit 1
            ;;
    esac
    
    # Report results
    print_header "Test Summary"
    
    if [ ${#failed_tests[@]} -eq 0 ]; then
        echo -e "${GREEN}✓ All tests passed!${NC}"
        return 0
    else
        echo -e "${RED}✗ ${#failed_tests[@]} test(s) failed:${NC}"
        for test in "${failed_tests[@]}"; do
            echo -e "  ${RED}• $test${NC}"
        done
        return 1
    fi
}

# Print results
print_results() {
    print_header "Test Results & Reports"
    
    echo ""
    echo -e "${YELLOW}📊 Generated Reports:${NC}"
    
    if [ -f "$RESULTS_DIR/ui-break-$TIMESTAMP.html" ]; then
        echo -e "  ${GREEN}✓${NC} UI Navigation: $RESULTS_DIR/ui-break-$TIMESTAMP.html"
    fi
    
    if [ -f "$RESULTS_DIR/vision-break-$TIMESTAMP.html" ]; then
        echo -e "  ${GREEN}✓${NC} Vision Precision: $RESULTS_DIR/vision-break-$TIMESTAMP.html"
    fi
    
    if [ -f "$RESULTS_DIR/ftp-break-$TIMESTAMP.html" ]; then
        echo -e "  ${GREEN}✓${NC} FTP Logic: $RESULTS_DIR/ftp-break-$TIMESTAMP.html"
    fi
    
    if [ -f "$RESULTS_DIR/load-results-$TIMESTAMP.json" ]; then
        echo -e "  ${GREEN}✓${NC} Load Test: $RESULTS_DIR/load-results-$TIMESTAMP.json"
    fi
    
    echo ""
    echo -e "${YELLOW}📋 Full Log:${NC}"
    echo -e "  ${GREEN}${LOG_FILE}${NC}"
    
    echo ""
    echo -e "${YELLOW}🔍 View Playwright Reports:${NC}"
    echo -e "  ${GREEN}npx playwright show-report $RESULTS_DIR/${NC}"
    
    echo ""
    echo -e "${YELLOW}📈 Analyze Load Results:${NC}"
    if [ -f "$RESULTS_DIR/load-results-$TIMESTAMP.json" ]; then
        echo -e "  ${GREEN}cat $RESULTS_DIR/load-results-$TIMESTAMP.json | jq '.metrics'${NC}"
    fi
}

# Main execution
main() {
    # Start time
    START_TIME=$(date +%s)
    
    # Check dependencies
    check_dependencies
    
    # Run tests
    if run_tests; then
        TEST_RESULT=0
    else
        TEST_RESULT=1
    fi
    
    # End time
    END_TIME=$(date +%s)
    DURATION=$((END_TIME - START_TIME))
    MINUTES=$((DURATION / 60))
    SECONDS=$((DURATION % 60))
    
    # Print results
    print_results
    
    # Final status
    echo ""
    echo -e "${BLUE}╔════════════════════════════════════════════════════════════════════╗${NC}"
    
    if [ $TEST_RESULT -eq 0 ]; then
        echo -e "${BLUE}║              ${GREEN}✓ ALL TESTS PASSED SUCCESSFULLY${NC}${BLUE}             ║${NC}"
    else
        echo -e "${BLUE}║             ${RED}✗ SOME TESTS FAILED - SEE LOG ABOVE${NC}${BLUE}             ║${NC}"
    fi
    
    echo -e "${BLUE}║                                                                    ║${NC}"
    echo -e "${BLUE}║  Duration: ${GREEN}${MINUTES}m ${SECONDS}s${NC}${BLUE}                                        ║${NC}"
    echo -e "${BLUE}╚════════════════════════════════════════════════════════════════════╝${NC}"
    echo ""
    
    exit $TEST_RESULT
}

# Execute main
main
