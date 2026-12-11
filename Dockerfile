FROM node:20-alpine AS builder

WORKDIR /app

RUN corepack enable

# Manifests only, so the dependency layer is cached until a lockfile changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/backend/package.json packages/backend/
COPY packages/frontend/package.json packages/frontend/
COPY packages/shared/package.json packages/shared/

RUN pnpm install --frozen-lockfile

COPY packages ./packages

# The frontend build also copies its output into packages/backend/public (single-origin deploy).
RUN pnpm --filter @easy-voice/backend build \
 && pnpm --filter @easy-voice/frontend build

# `pnpm deploy` yields a pruned tree: the backend's production dependencies only, plus
# whatever `files` lists (dist). No devDependencies, no src/tests, no workspace leftovers.
RUN pnpm --filter @easy-voice/backend deploy --prod --legacy /app/output \
 && find /app/output/dist -name '*.map' -delete


FROM node:20-alpine

RUN apk add --no-cache ffmpeg

WORKDIR /app

ENV NODE_ENV=production

COPY --from=builder /app/output/ ./
# Static frontend (served by express.static). Absent in an API-only deployment.
COPY --from=builder /app/packages/backend/public ./public

# Writable runtime dirs; audio is normally a mounted volume.
RUN mkdir -p audio logs

EXPOSE 3000

CMD ["node", "dist/server.js"]
