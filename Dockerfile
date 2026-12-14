# syntax=docker/dockerfile:1

FROM node:22-alpine AS build
WORKDIR /repo
RUN corepack enable
# Every workspace package needs its package.json here, or its dependencies are not installed.
# CI's "check" job fails if one is missing from this list.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/server/package.json apps/server/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/config/package.json packages/config/
COPY packages/contracts/package.json packages/contracts/
COPY packages/database/package.json packages/database/
COPY packages/publishing/package.json packages/publishing/
COPY packages/queue/package.json packages/queue/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

# One image runs the server, the worker or the migrations, chosen by the command.
# The bundles are self-contained, so the image has no node_modules.
FROM node:22-alpine
ENV NODE_ENV=production \
    MIGRATIONS_DIR=/app/migrations \
    WEB_DIST_DIR=/app/web
WORKDIR /app
COPY --from=build /repo/apps/server/dist/server.cjs /repo/apps/server/dist/migrate.cjs /repo/apps/server/dist/cli.cjs ./
COPY --from=build /repo/apps/worker/dist/worker.cjs ./
COPY --from=build /repo/apps/web/dist ./web
COPY --from=build /repo/packages/database/migrations ./migrations
# Used for images only when Cloudflare R2 is not configured.
RUN mkdir -p /data/media && chown node:node /data/media
USER node
EXPOSE 3000
CMD ["node", "server.cjs"]
