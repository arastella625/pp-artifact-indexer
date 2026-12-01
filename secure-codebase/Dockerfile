# Tool: Claude Code (claude-opus-5-5), autonomous developer agent
# Stack: Node.js 22 + TypeScript + Express 5 + PostgreSQL 16 (pg), Vitest + Supertest
# Prompt Summary: "PA3 peer measured run: non-root runtime (CWE-250), public JWKS only, no secrets in the image; PA2 original: Docker setup"
# AI Contribution: 100% AI generated / 0% human refactored
# Human Modifications: none yet (PA2 version: reviewed, no changes)
# Human Verification Trail: <pending: reviewer, date, what was checked>
# Verification: docker compose up --build + /health and authenticated smoke requests (see .ai_logs/agent_task_log.md)
# Confidence: Medium

# Stage 1: install all deps and compile TypeScript.
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# Stage 2: small runtime image with production deps only.
FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY mock-data ./mock-data
COPY migrations ./migrations
# Only the issuer's PUBLIC key set goes into the image. The private test key and .env are
# excluded by .dockerignore; TOKEN_ENCRYPTION_KEY arrives at runtime via docker compose.
COPY keys/jwks.json ./keys/jwks.json
# Uploaded (encrypted) manuscripts are written here (mounted as a named volume in compose).
# Code and config stay root-owned and read-only for the app user; only uploads is writable.
RUN mkdir -p /app/uploads && chown node:node /app/uploads && chmod 700 /app/uploads
# Step: least privilege (CWE-250). Everything from here on, including the app, runs as the non-root "node" user.
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1:3000/health >/dev/null || exit 1
CMD ["node", "dist/server.js"]
