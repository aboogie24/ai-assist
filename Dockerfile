# One image definition, two targets: `server` and `web`. Build context is the repo root.
FROM node:22-alpine AS base
# pnpm is fetched once here into a shared place, so the container can start as any user without downloading it again.
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
RUN corepack install && chmod -R a+rX /opt/corepack
COPY packages/core/package.json packages/core/
COPY packages/router/package.json packages/router/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/mobile/package.json apps/mobile/
RUN pnpm install --frozen-lockfile --filter "@ai-assist/server..." --filter "@ai-assist/web..."
COPY packages packages

FROM base AS server
# The release version, set by the build workflow. Empty for a local build.
ARG APP_VERSION=""
# For backups: pg_dump and psql matching the database's version, and gpg to encrypt them.
RUN apk add --no-cache postgresql17-client gnupg
COPY apps/server apps/server
ENV NODE_ENV=production APP_VERSION=$APP_VERSION
EXPOSE 4000
CMD ["pnpm", "--filter", "@ai-assist/server", "start"]

FROM base AS web
ARG APP_VERSION=""
COPY apps/web apps/web
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @ai-assist/web build
ENV NODE_ENV=production
EXPOSE 3000
CMD ["pnpm", "--filter", "@ai-assist/web", "start"]
