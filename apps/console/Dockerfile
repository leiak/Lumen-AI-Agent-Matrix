# console —— 前端控制台（SPA，nginx 静态托管）
#
# 依据：docs/engineering/engineering-standards.md ES-01
#       （`apps/` 下每个子目录是一个**可部署单元**，必须有独立 Dockerfile）
#       与 §1.2 的「apps/ 目录 ↔ 部署组件映射」
#       （`agentvisor-console` = Deployment + nginx 静态托管，3 副本）。
#
# 构建上下文是**仓库根目录**：
#   docker build -f apps/console/Dockerfile -t agentvisor-console:0.1.0 .
#
# 与平台进程的区别：控制台是**纯静态资源**，运行阶段没有 Node 进程，
# 因此 runtime 阶段直接用 nginx 托管 `dist/`，不做 `pnpm deploy`。

# ---------------------------------------------------------------- 构建阶段
FROM node:22-alpine AS builder

WORKDIR /app

ENV COREPACK_NPM_REGISTRY=https://registry.npmmirror.com
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps

RUN pnpm install --frozen-lockfile
# 控制台的构建只依赖自身与共享的 protocol 包（ES-04：apps 之间不互相 import）
RUN pnpm --filter @agentvisor/console build

# ---------------------------------------------------------------- 运行阶段
FROM nginx:1.27-alpine AS runtime

ENV TZ=UTC

# nginx 自带的模板机制：/etc/nginx/templates/*.template 会被 envsubst 渲染到
# /etc/nginx/conf.d/，因此镜像里不写死上游地址（compose 里用 API_UPSTREAM 覆盖）。
ENV API_UPSTREAM=http://api:8080

COPY --from=builder /app/apps/console/dist /usr/share/nginx/html
COPY apps/console/nginx.conf.template /etc/nginx/templates/default.conf.template

EXPOSE 8080
