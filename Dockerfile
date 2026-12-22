# Demo image: the five workflows, the mock services and a pinned n8n, all keyless.
# Build:  docker compose build     Run:  docker compose up

FROM node:24-bookworm-slim AS n8n
WORKDIR /build
COPY tools/n8n/package.json tools/n8n/package-lock.json ./
RUN npm ci --no-audit --no-fund && npm cache clean --force

FROM node:24-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

FROM node:24-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=n8n --chown=node:node /build/node_modules ./tools/n8n/node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node tools/n8n/package.json ./tools/n8n/
COPY --chown=node:node src ./src
COPY --chown=node:node scripts/demo.ts scripts/healthcheck.ts ./scripts/
COPY --chown=node:node workflows ./workflows
RUN mkdir -p .n8n .runtime && chown node:node .n8n .runtime
USER node
# Inside the container both servers listen on every interface; compose publishes them on 127.0.0.1 only.
ENV BIND_HOST=0.0.0.0
CMD ["node", "scripts/demo.ts"]
