# orchestrator-service —— 编排 worker：DSL → Temporal 工作流提交 + 执行态镜像
#
# 依据：docs/engineering/engineering-standards.md ES-01
#       （`apps/` 下每个子目录是一个**可部署单元**，必须有独立 Dockerfile）
#       与 §1.2 的「apps/ 目录 ↔ 部署组件映射」。
#
# 构建上下文是**仓库根目录**：
#   docker build -f apps/orchestrator-service/Dockerfile -t agentvisor-orchestration-worker:0.1.0 .
#
# 本文件是 `orchestrator-service` 的**唯一**镜像构建入口；
# `deploy/compose/docker-compose.yml` 只引用它，不再另建 `deploy/docker/*.Dockerfile`（C-68）。

# ---------------------------------------------------------------- 构建阶段
FROM node:22-alpine AS builder

WORKDIR /app

# pnpm 版本由 package.json#packageManager 固定；corepack 保证各环境一致。
ENV COREPACK_NPM_REGISTRY=https://registry.npmmirror.com
RUN corepack enable

# 先拷贝依赖清单（命中 Docker 层缓存），再拷贝源码。
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
COPY tools ./tools
# 代码生成的真源：错误码表与 Manifest Schema（ES-03：生成物不得手写）
COPY docs/contracts ./docs/contracts

RUN pnpm install --frozen-lockfile
# 生成物必须与真源同步后才允许构建（ES-03 / CI-06）
RUN pnpm codegen
# 只构建本应用及其依赖的 packages（turbo 按依赖图裁剪）
RUN pnpm --filter @agentvisor/orchestrator-service... build
# 产出「可直接运行」的目录：只含运行时依赖与本应用产物
RUN pnpm --filter @agentvisor/orchestrator-service --prod deploy --legacy /out

# ---------------------------------------------------------------- 运行阶段
FROM node:22-alpine AS runtime

WORKDIR /app
ENV NODE_ENV=production
ENV TZ=UTC

# 非 root 运行（ES-34）
RUN addgroup -S agentvisor && adduser -S -G agentvisor agentvisor

COPY --from=builder --chown=agentvisor:agentvisor /out ./

USER agentvisor

CMD ["node", "dist/main.js"]
