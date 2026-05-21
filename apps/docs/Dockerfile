FROM node:24.15.0-alpine3.23 AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME/bin:$PATH"
RUN apk add --no-cache libc6-compat && \
    corepack enable && \
    pnpm install turbo --global

FROM base AS builder
WORKDIR /app
COPY . .
RUN turbo prune --scope=docs --docker

FROM base AS installer
WORKDIR /app

COPY --from=builder /app/out/json/ .
COPY --from=builder /app/out/pnpm-lock.yaml ./pnpm-lock.yaml
COPY --from=builder /app/out/pnpm-workspace.yaml ./pnpm-workspace.yaml
RUN pnpm install --frozen-lockfile

COPY --from=builder /app/out/full/ .
COPY --from=builder /app/turbo.json turbo.json

RUN turbo run build --filter=docs...

FROM nginx:1.30.1-alpine3.23 AS runner
# Run as the non-root `nginx` user (uid 101) baked into the base image —
# matching the non-root pattern in the web/server/operator Dockerfiles.
# A non-root master process can't bind :80, so serve on :8080 instead,
# point the pid file at a writable path, and hand the nginx user the
# directories nginx writes to at runtime (pid file + temp dirs).
RUN sed -i 's/listen       80;/listen       8080;/' /etc/nginx/conf.d/default.conf && \
    sed -i 's#pid        /run/nginx.pid;#pid        /tmp/nginx.pid;#' /etc/nginx/nginx.conf && \
    chown -R nginx:nginx /var/cache/nginx
COPY --from=installer --chown=nginx:nginx /app/apps/docs/dist /usr/share/nginx/html
USER nginx
EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]
