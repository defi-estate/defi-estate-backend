# syntax=docker/dockerfile:1

# ---- Builder stage ----
FROM oven/bun:1 AS builder

WORKDIR /app

# Install dependencies first for better layer caching
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# Copy source and build
COPY . .
RUN bun run build

# ---- Runtime stage ----
FROM oven/bun:1-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production \
    PORT=3001

# Install production dependencies only
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile

# Copy built output and migrations (run `bunx drizzle-kit migrate` as a release step)
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/drizzle ./drizzle

# The API holds the Stellar admin key: never run it as root.
USER bun

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD bun -e "fetch('http://localhost:' + (process.env.PORT ?? 3001) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "run", "dist/index.js"]
