# The images of the private test copy (docs/staging-steps.md). Build from the repository's root:
#   docker build -f infra/staging/Dockerfile --target api .
# Targets: api (also the tools: migrate, seed, ...), hq, storefront, web (Caddy with the till and kitchen screen).
# No secret is ever an argument or a file here: all settings come from the environment when a container starts.

FROM node:24-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true

FROM base AS build
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install --global "$(node -p "require('./package.json').packageManager")"
# Fills pnpm's store from the lockfile alone, so a change of code does not download everything again.
RUN pnpm fetch
COPY . .
RUN pnpm install --frozen-lockfile --offline
RUN pnpm --filter @tably/api --filter @tably/hq --filter @tably/storefront --filter @tably/terminal --filter @tably/kds \
      --workspace-concurrency=2 build
# Each server's own runtime packages, without the dev tools; its build is copied next to them.
RUN for app in api hq storefront; do \
      pnpm --filter "@tably/$app" --prod --legacy deploy "/out/$app" || exit 1; \
    done \
    && rm -rf /out/api/dist /out/hq/build /out/storefront/build \
    && cp -r apps/api/dist /out/api/dist \
    && cp -r apps/hq/build /out/hq/build \
    && cp -r apps/storefront/build /out/storefront/build

FROM base AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/api ./
USER node
EXPOSE 4000
CMD ["node", "dist/main.js"]

FROM base AS hq
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=build /out/hq ./
USER node
EXPOSE 3000
CMD ["node", "server/main.mjs", "./build/server/index.js"]

FROM base AS storefront
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=build /out/storefront ./
USER node
EXPOSE 3000
CMD ["node", "server/main.mjs", "./build/server/index.js"]

FROM caddy:2-alpine AS web
COPY infra/staging/web/Caddyfile /etc/caddy/Caddyfile
RUN HQ_HOST=hq.test SHOP_HOST=shop.test POS_HOST=pos.test caddy validate --config /etc/caddy/Caddyfile
COPY infra/staging/web/index.html /srv/start/index.html
COPY --from=build /repo/apps/terminal/dist /srv/terminal
COPY --from=build /repo/apps/kds/dist /srv/kds
USER 1000:1000
EXPOSE 8080

FROM postgres:18-alpine AS backup
# The same Postgres as the database, so pg_dump always understands it. age encrypts, rclone copies to R2.
RUN apk add --no-cache age rclone
COPY infra/staging/backup/ /opt/backup/
RUN chmod 755 /opt/backup/*.sh && install -d -o postgres -g postgres -m 700 /backups
USER postgres
ENTRYPOINT []
CMD ["/opt/backup/nightly.sh"]
