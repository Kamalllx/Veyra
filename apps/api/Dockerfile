# syntax=docker/dockerfile:1.7
# Veyra domain API — multi-stage build, non-root runtime. Build context: repository root.
FROM node:24-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /repo

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/contracts/package.json packages/contracts/
COPY packages/domain/package.json packages/domain/
COPY packages/optimization/package.json packages/optimization/
COPY packages/ai-orchestration/package.json packages/ai-orchestration/
COPY infrastructure/aws/package.json infrastructure/aws/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter @veyra/api...

FROM deps AS build
COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps/api ./apps/api
RUN pnpm --filter @veyra/api build \
 && pnpm --filter @veyra/api deploy --legacy --prod /out \
 && cp -r apps/api/dist /out/dist

FROM node:24-slim AS runtime
ENV NODE_ENV=production PORT=4000 INTERNAL_PORT=4001
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 4000 4001
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4000/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--enable-source-maps", "dist/main.js"]
