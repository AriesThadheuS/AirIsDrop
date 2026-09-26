# ─────────────────────────────────────────────────────────────────────────────
# AirIsDrop Multi-Stage Production & Testing Dockerfile
# ─────────────────────────────────────────────────────────────────────────────

# Stage 1: Build React Vite Client Frontend
FROM node:22-alpine AS client-builder
WORKDIR /app/client
COPY client/package*.json ./
RUN npm ci --silent
COPY client/ ./
RUN npm run build

# Stage 2: Express Server & Combined Production Runtime
FROM node:22-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=5000
ENV DB_HOST=mysql-db
ENV DB_PORT=3306
ENV DB_USER=airisdrop_user
ENV DB_PASSWORD=AirIsDropSecurePassword123!
ENV DB_NAME=airisdrop

COPY package*.json ./
RUN npm ci --only=production --silent

COPY server/ ./server/
COPY database/ ./database/
COPY server.js ./

# Copy built React client dist assets
COPY --from=client-builder /app/client/dist ./client/dist

EXPOSE 5000

HEALTHCHECK --interval=10s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "require('http').get('http://localhost:5000/health', (r) => { process.exit(r.statusCode === 200 ? 0 : 1); });"

CMD ["node", "server.js"]
