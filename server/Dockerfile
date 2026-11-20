# ═══════════════════════════════════════════════════════════════════════════
# AirIsDrop Express Backend — Production Dockerfile
# Compatible with Google Cloud Run, Render, Railway, Fly.io
# Exposes PORT env var (Cloud Run sets this automatically)
# ═══════════════════════════════════════════════════════════════════════════

# Stage 1 — Deps (cached layer)
FROM node:20-alpine AS deps
WORKDIR /app
COPY server/package*.json ./
RUN npm ci --omit=dev --ignore-scripts

# Stage 2 — Runtime
FROM node:20-alpine AS runtime
RUN apk add --no-cache dumb-init
WORKDIR /app

# Copy production deps and server source
COPY --from=deps /app/node_modules ./node_modules
COPY server/ ./

# Non-root user for Cloud Run security
RUN addgroup -S airisdrop && adduser -S airisdrop -G airisdrop
USER airisdrop

# Cloud Run / Railway inject PORT — Express binds to it
ENV PORT=8080
ENV NODE_ENV=production
EXPOSE 8080

# dumb-init: proper signal handling for graceful shutdown
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "server.js"]

# ── Health-check (Cloud Run uses HTTP, not Docker exec) ──────────────────
HEALTHCHECK --interval=30s --timeout=10s --retries=3 \
  CMD wget -qO- http://localhost:8080/api/health || exit 1
