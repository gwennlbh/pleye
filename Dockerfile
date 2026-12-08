FROM oven/bun:1.4.5 AS builder


WORKDIR /app

COPY bun.lock /app/bun.lock
COPY package.json  /app/package.json

RUN bun install --frozen-lockfile

FROM builder AS build

COPY . .

RUN MASTER_KEY=buildingggggg DATABASE_URL=psql://building bun run build

# Run under Node instead of Bun: runtime diagnostics are incomplete under
# Bun's Node-compat layer (no GC metrics, active handles/requests always
# report 0), and Bun burned ~1.75x the CPU of Node for identical load in
# local testing. This A/B isolates whether the CPU ramp is Bun-specific and
# restores full runtime observability under Node.
FROM node:22-slim AS runner

WORKDIR /app

COPY --from=build /app /app

ARG VERSION=dev
ENV VERSION=$VERSION

EXPOSE 3000

# Preview deployments (PREVIEW=true) run read-only against the production
# database: they must not attempt migrations (which would fail against a
# read-only database anyway). They skip the migration step entirely.
ENTRYPOINT [ "sh", "-c", "if [ \"$PREVIEW\" = \"true\" ]; then exec node build/index.js; fi; node node_modules/drizzle-kit/bin.cjs migrate && node build/index.js" ]
