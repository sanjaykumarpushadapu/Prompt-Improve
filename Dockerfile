# Prompt Improver production image: npm workspaces (packages/core, apps/server, apps/web) on Node 22.

FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN chown node:node /app
USER node
# Manifests first so dependency layers are cached until the lockfile changes.
COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node packages/core/package.json packages/core/
COPY --chown=node:node apps/server/package.json apps/server/
COPY --chown=node:node apps/web/package.json apps/web/
RUN npm ci

FROM deps AS build
COPY --chown=node:node . .
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS prod
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/packages/core/package.json packages/core/
COPY --from=build --chown=node:node /app/packages/core/dist packages/core/dist
COPY --from=build --chown=node:node /app/apps/server/package.json apps/server/
COPY --from=build --chown=node:node /app/apps/server/dist apps/server/dist
COPY --from=build --chown=node:node /app/apps/web/dist apps/web/dist
# The feedback log and learned instructions are written to /app/data by default.
RUN mkdir data && chown node:node data
USER node
EXPOSE 8787
# Equivalent to `npm start`, but node as PID 1 receives stop signals directly.
CMD ["node", "apps/server/dist/index.js"]
