FROM oven/bun:1.4.5 AS builder


WORKDIR /app

COPY bun.lock /app/bun.lock
COPY package.json  /app/package.json

RUN bun install --frozen-lockfile

FROM builder AS runner

COPY . .

RUN MASTER_KEY=buildingggggg DATABASE_URL=psql://building bun run build

ARG VERSION=dev
ENV VERSION=$VERSION

EXPOSE 3000

# Preview deployments (PREVIEW=true) run read-only against the production
# database: they must not attempt migrations (which would fail against a
# read-only database anyway). They skip the migration step entirely.
ENTRYPOINT [ "sh", "-c", "if [ \"$PREVIEW\" = \"true\" ]; then exec bun run build/index.js; fi; bun run db:migrate && bun run build/index.js" ]
