# Stage 1: Build stage
FROM node:20-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci --only=production

COPY server.js schema.sql ./

# Stage 2: Hardened Production Runtime
FROM node:20-alpine AS runner

WORKDIR /app

# Create non-root nodeuser
RUN addgroup -S nodegroup && adduser -S nodeuser -G nodegroup

# Copy node_modules and code from builder
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/server.js ./server.js
COPY --from=builder /app/schema.sql ./schema.sql
COPY --from=builder /app/package.json ./package.json

# Create uploads directory with non-root ownership
RUN mkdir -p /app/uploads && chown -R nodeuser:nodegroup /app

USER nodeuser

EXPOSE 5000

ENV NODE_ENV=production
ENV PORT=5000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:5000/api/health || exit 1

CMD ["node", "server.js"]
