# AgentVisor 数据库迁移 Job 镜像
#
# 与部署拓扑 §6.1 一致：镜像内含 PostgreSQL 16 客户端（psql）与
# docs/data/migrations/*.sql；生产按 **digest** 引用，不按 tag。
#
# 构建上下文是**仓库根目录**（迁移脚本在 docs/data/migrations 下）：
#   docker build -f apps/migrate/Dockerfile -t agentvisor-migrate:<sha> .

FROM postgres:16-alpine

RUN apk add --no-cache bash

WORKDIR /migrations

# 迁移脚本是**只读输入**：迁移由 entrypoint 逐个执行，脚本本身不改。
COPY docs/data/migrations/ /migrations/
COPY apps/migrate/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

ENV PGCONNECT_TIMEOUT=10
ENV DATABASE_LOCK_TIMEOUT_MS=10000

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
