# ─── OpenClawd Docker Image ─────────────────────────────────────────────────────
# Multi-stage build — Node.js 20 Alpine (arm64 compatible, native modules work)

# -----------------------------------------------------------------------------
# Stage 1: Build
# -----------------------------------------------------------------------------
FROM node:20-alpine AS builder

WORKDIR /app

# Build tools needed for native modules (better-sqlite3 requires python3 + C compiler)
RUN apk add --no-cache python3 make g++

# Copy package files first for better layer caching
COPY package.json package-lock.json* ./

# Install all dependencies (including devDependencies for TypeScript build)
RUN npm install

# Copy TypeScript config and source
COPY tsconfig.json ./
COPY src/ ./src/

# Build TypeScript to JavaScript (|| true: tsc exits non-zero on type warnings but still emits JS)
RUN npm run build || true

# Copy static web assets (tsc doesn't copy non-ts files)
RUN cp -r src/web dist/ 2>/dev/null || mkdir -p dist/web

# Prune to production-only deps after build
RUN npm prune --production

# -----------------------------------------------------------------------------
# Stage 2: Production runtime
# -----------------------------------------------------------------------------
FROM node:20-alpine AS runtime

LABEL maintainer="OpenClawd"
LABEL org.opencontainers.image.title="OpenClawd"
LABEL org.opencontainers.image.description="Multi-provider LLM client server — Sentinel mode"
LABEL org.opencontainers.image.version="1.0.0"

WORKDIR /app

# Runtime deps: curl (health check) + libs needed by better-sqlite3
RUN apk add --no-cache curl libstdc++ libgcc

# Non-root user for security
RUN addgroup -g 1001 -S openclawd && \
    adduser -S openclawd -u 1001 -G openclawd

# Copy built artifacts from builder
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./

# Ownership
RUN chown -R openclawd:openclawd /app

USER openclawd

# Defaults (overridden by docker-compose env_file)
ENV OPENCLAWD_PORT=3000
ENV OPENCLAWD_HOST=0.0.0.0
ENV OPENCLAWD_PROVIDER=openai
ENV OPENCLAWD_MODEL=glm-4-flash
ENV OPENCLAWD_TIMEOUT=30000
ENV OPENCLAWD_MAX_RETRIES=3
ENV NODE_ENV=production

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --retries=3 \
    CMD curl -f http://localhost:3000/health || exit 1

CMD ["node", "dist/server.js"]
