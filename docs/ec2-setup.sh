#!/usr/bin/env bash
# =============================================================
#  AirIsDrop — EC2 One-Shot Setup Script
#  Run this INSIDE the EC2 instance (after SSH in)
#  EC2 IP: 16.179.221.47
#  RDS:    database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com
# =============================================================
set -e

echo "=== [1/8] Updating apt & installing Node.js 22 ==="
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git
node --version
npm --version

echo "=== [2/8] Installing PM2 ==="
sudo npm install -g pm2

echo "=== [3/8] Cloning / updating AirIsDrop ==="
cd /home/ubuntu
if [ -d "AirIsDrop" ]; then
  cd AirIsDrop && git pull origin main
else
  git clone https://github.com/AriesThadheuS/AirIsDrop.git
  cd AirIsDrop
fi

echo "=== [4/8] Writing server/.env ==="
JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
JWT_REFRESH=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")

cat > server/.env << ENVEOF
NODE_ENV=production
PORT=3000
DB_HOST=database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com
DB_PORT=3306
DB_USER=admin
DB_PASSWORD=BlzHCYtxtBWmNoEYKExE
DB_NAME=airisdrop
DB_SSL=true
JWT_SECRET=${JWT_SECRET}
JWT_REFRESH_SECRET=${JWT_REFRESH}
CORS_ORIGIN=https://airisdrop.web.app,https://airdrop-e819e.web.app,http://16.179.221.47:3000
UPLOAD_DIR=./uploads/
MAX_FILE_SIZE=1073741824
ENVEOF
echo "server/.env written (secrets not shown)"

echo "=== [5/8] Installing npm dependencies ==="
cd /home/ubuntu/AirIsDrop/server
npm install
cd /home/ubuntu/AirIsDrop

echo "=== [6/8] Creating uploads & logs directories ==="
mkdir -p /home/ubuntu/AirIsDrop/server/uploads /home/ubuntu/AirIsDrop/server/logs

echo "=== [7/8] Initialising RDS schema ==="
node server/scripts/init-cloud-db.js

echo "=== [8/8] Starting backend with PM2 ==="
cd /home/ubuntu/AirIsDrop/server
pm2 delete airisdrop-server 2>/dev/null || true
pm2 start ecosystem.config.js --env production
pm2 save
sudo env PATH=$PATH:/usr/bin pm2 startup systemd -u ubuntu --hp /home/ubuntu

echo ""
echo "=== Health Check ==="
sleep 3
curl -s http://localhost:3000/api/health | python3 -m json.tool || curl -s http://localhost:3000/api/health
echo ""
echo "=== DONE — EC2 setup complete ==="
