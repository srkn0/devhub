FROM node:24.15.0-alpine3.23 AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME/bin:$PATH"
RUN apk add --no-cache libc6-compat && \
    corepack enable && \
    pnpm install turbo --global

FROM base AS builder
RUN apk add --no-cache openssl
WORKDIR /app
COPY . .
RUN turbo prune --scope=server --docker

FROM base AS installer
WORKDIR /app

COPY --from=builder /app/.gitignore .gitignore
COPY --from=builder /app/out/json/ .
COPY --from=builder /app/out/pnpm-lock.yaml ./pnpm-lock.yaml
COPY --from=builder /app/out/pnpm-workspace.yaml ./pnpm-workspace.yaml
COPY --from=builder /app/out/full/packages/db/prisma ./packages/db/prisma
COPY --from=builder /app/out/full/packages/db/prisma.config.ts ./packages/db/prisma.config.ts
RUN mkdir -p apps/server && echo 'DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy"' > apps/server/.env
RUN pnpm install --frozen-lockfile

COPY --from=builder /app/out/full/ .
COPY --from=builder /app/turbo.json turbo.json

RUN turbo run build --filter=server...

RUN pnpm deploy --prod --legacy --filter=server /app/deploy/server

FROM base AS runner
WORKDIR /app

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 serverjs

COPY --from=installer /app/apps/server/dist ./dist
COPY --from=installer /app/deploy/server/node_modules ./node_modules

# Prisma schema + migrations + config land at /app so `prisma migrate deploy`
# (invoked by the chart's migrations initContainer) resolves
# `prisma/schema` and `prisma/migrations` correctly.
COPY --from=builder /app/out/full/packages/db/prisma ./prisma
COPY --from=builder /app/out/full/packages/db/prisma.config.ts ./prisma.config.ts

USER serverjs

CMD ["node", "dist/index.mjs"]
