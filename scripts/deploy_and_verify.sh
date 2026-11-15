#!/bin/bash

# ============================================================
# Stitch UI Deploy & Verify Script
# ============================================================
#
# Automates the deployment and verification of Stitch UI fixes
# to Firebase Hosting with comprehensive post-deploy testing.
#
# Usage:
#   bash scripts/deploy_and_verify.sh [environment]
#
# Environments:
#   staging   - Deploy to staging channel
#   live      - Deploy to production (requires confirmation)
#

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
NC='\033[0m' # No Color

# Configuration
ENVIRONMENT=${1:-staging}
PROJECT_ID="airisdrop"
STAGING_CHANNEL="staging-stitch-ui"
LIVE_URL="https://airisdrop.web.app/landingpage"
STAGING_URL="https://${STAGING_CHANNEL}--${PROJECT_ID}.web.app/landingpage"

echo -e "${CYAN}🚀 Stitch UI Deploy & Verify Script${NC}\n"

# Step 1: Verify Firebase CLI is installed
echo -e "${CYAN}📋 Step 1: Checking Firebase CLI${NC}"
if ! command -v firebase &> /dev/null; then
  echo -e "${RED}❌ Firebase CLI not found. Install with: npm install -g firebase-tools${NC}"
  exit 1
fi
FIREBASE_VERSION=$(firebase --version | head -n 1)
echo -e "${GREEN}✅ Firebase CLI installed: ${FIREBASE_VERSION}${NC}\n"

# Step 2: Verify local changes
echo -e "${CYAN}📋 Step 2: Verifying local changes${NC}"
if [ -z "$(git status --short)" ]; then
  echo -e "${YELLOW}⚠️  No uncommitted changes detected${NC}"
else
  echo -e "${GREEN}✅ Changes detected:${NC}"
  git status --short | head -10
fi
echo ""

# Step 3: Verify Firebase configuration
echo -e "${CYAN}📋 Step 3: Verifying Firebase configuration${NC}"
if [ ! -f "firebase.json" ]; then
  echo -e "${RED}❌ firebase.json not found${NC}"
  exit 1
fi
echo -e "${GREEN}✅ firebase.json found${NC}\n"

# Step 4: Verify public directory structure
echo -e "${CYAN}📋 Step 4: Verifying public directory structure${NC}"
REQUIRED_FILES=("public/landingpage.html" "public/css/stitch.css" "public/js/ux-engine.js" "public/js/app.js")
for file in "${REQUIRED_FILES[@]}"; do
  if [ -f "$file" ]; then
    echo -e "${GREEN}✅ $file${NC}"
  else
    echo -e "${RED}❌ $file NOT FOUND${NC}"
    exit 1
  fi
done
echo ""

# Step 5: Verify asset paths in HTML
echo -e "${CYAN}📋 Step 5: Verifying absolute asset paths in HTML${NC}"
if grep -q 'href="css/' public/landingpage.html; then
  echo -e "${RED}❌ Relative CSS path detected in HTML${NC}"
  exit 1
fi
if grep -q 'src="js/' public/landingpage.html; then
  echo -e "${RED}❌ Relative JS path detected in HTML${NC}"
  exit 1
fi
echo -e "${GREEN}✅ All asset paths are absolute (start with /)${NC}\n"

# Step 6: Confirm deployment environment
echo -e "${CYAN}📋 Step 6: Deployment target${NC}"
if [ "$ENVIRONMENT" = "live" ]; then
  echo -e "${YELLOW}⚠️  WARNING: You are about to deploy to PRODUCTION${NC}"
  echo -e "${YELLOW}URL: ${LIVE_URL}${NC}"
  read -p "Continue? (yes/no): " -r REPLY
  if [[ ! $REPLY =~ ^[Yy][Ee][Ss]$ ]]; then
    echo -e "${RED}❌ Deployment cancelled${NC}"
    exit 1
  fi
  DEPLOY_TARGET="hosting:${PROJECT_ID}"
  VERIFY_URL="$LIVE_URL"
else
  echo -e "${GREEN}Deploying to staging channel: ${STAGING_CHANNEL}${NC}"
  DEPLOY_TARGET="hosting:${PROJECT_ID}:${STAGING_CHANNEL}"
  VERIFY_URL="$STAGING_URL"
fi
echo ""

# Step 7: Deploy to Firebase
echo -e "${CYAN}🚀 Step 7: Deploying to Firebase Hosting${NC}"
echo "Command: firebase deploy --only ${DEPLOY_TARGET}"
if firebase deploy --only "$DEPLOY_TARGET"; then
  echo -e "${GREEN}✅ Deployment successful${NC}\n"
else
  echo -e "${RED}❌ Deployment failed${NC}"
  exit 1
fi

# Step 8: Wait for deployment to propagate
echo -e "${CYAN}⏳ Step 8: Waiting for deployment to propagate (30 seconds)${NC}"
sleep 30
echo -e "${GREEN}✅ Ready for verification${NC}\n"

# Step 9: Run asset verification
echo -e "${CYAN}📋 Step 9: Running asset verification${NC}"
echo "URL: ${VERIFY_URL}"
echo ""

if command -v node &> /dev/null; then
  if node scripts/verify_stitch_ui.js "$VERIFY_URL"; then
    echo -e "${GREEN}✅ Asset verification passed${NC}"
  else
    echo -e "${YELLOW}⚠️  Asset verification encountered issues${NC}"
    echo "Check browser DevTools for more details"
  fi
else
  echo -e "${YELLOW}⚠️  Node.js not found, skipping verification script${NC}"
  echo "Run manually: node scripts/verify_stitch_ui.js ${VERIFY_URL}"
fi
echo ""

# Step 10: Display post-deploy checklist
echo -e "${CYAN}📋 Step 10: Post-Deploy Verification Checklist${NC}"
echo ""
echo "Visit: ${VERIFY_URL}"
echo ""
echo "In browser DevTools (F12):"
echo "  [ ] Network tab → stitch.css should be 200, not 404"
echo "  [ ] Network tab → ux-engine.js should be 200, not 404"
echo "  [ ] Console tab → NO errors about missing CSS/JS"
echo "  [ ] Elements tab → Header has dark background (#0c0e15)"
echo "  [ ] Elements tab → Brand text is cyan (#00f0ff), not blue"
echo ""
echo "Visually verify:"
echo "  [ ] Header is dark (not white)"
echo "  [ ] Brand text 'AirIsDrop' is cyan"
echo "  [ ] 'System Live' badge is bright green with animation"
echo "  [ ] Login/Sign Up buttons are styled properly"
echo "  [ ] Hero title has gradient effect"
echo "  [ ] Feature cards have glassmorphism"
echo ""

# Step 11: Display deployment summary
echo -e "${CYAN}📊 Deployment Summary${NC}"
echo -e "Environment:     ${GREEN}${ENVIRONMENT}${NC}"
echo -e "Project:         ${GREEN}${PROJECT_ID}${NC}"
echo -e "Target URL:      ${GREEN}${VERIFY_URL}${NC}"
echo -e "Deployed at:     ${GREEN}$(date)${NC}"
echo ""

# Step 12: Next steps
echo -e "${CYAN}📝 Next Steps${NC}"
echo "1. Open browser and visit: ${VERIFY_URL}"
echo "2. Verify styles are applied correctly"
echo "3. Check browser DevTools Network tab for any 404 errors"
echo "4. If successful, promote staging to live:"
echo "   firebase hosting:channel:deploy ${PROJECT_ID}:${STAGING_CHANNEL} --expires=30d"
echo ""

echo -e "${GREEN}✅ Deployment complete!${NC}"
