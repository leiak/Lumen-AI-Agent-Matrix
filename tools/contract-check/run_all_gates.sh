#!/usr/bin/env bash
# AgentVisor 本地门禁一键执行脚本
#
# 与 CI 的 Stage 1（部分）+ Stage 4（全部）等价。
# 规则 CI-27：本地脚本与 CI 配置必须同源 —— CI 调用本脚本，而不是各写一套命令。
#
# 用法：
#   bash tools/contract-check/run_all_gates.sh
#   bash tools/contract-check/run_all_gates.sh --skip-docker   # 跳过需要 Docker 的项
#   AGENTVISOR_RUN_CAPACITY=1 bash tools/contract-check/run_all_gates.sh   # 额外跑 L-16 容量实测（~4 分钟）
#
# 退出码：0 = 全部通过；1 = 有失败项

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

SKIP_DOCKER=0
[ "${1:-}" = "--skip-docker" ] && SKIP_DOCKER=1

# Windows 下 Python 默认按 GBK 输出，管道采集 CI 日志时遇到 "−"/"↔" 等字符会抛
# UnicodeEncodeError 中断门禁。统一强制 UTF-8 输出。
export PYTHONIOENCODING=utf-8

FAILED=0
PASSED=0

run() {
  local name="$1"; shift
  echo ""
  echo "======================================================================"
  echo ">>> $name"
  echo "======================================================================"
  if "$@"; then
    echo "<<< PASS  $name"
    PASSED=$((PASSED + 1))
  else
    echo "<<< FAIL  $name"
    FAILED=$((FAILED + 1))
  fi
}

# ---------------------------------------------------------------- Stage 4
run "L0  文档体系一致性"        python docs/_lint_docs.py
run "V1-8 契约一致性（含样例语料）" python docs/contracts/verify-contracts.py --samples
run "V5  Schema 镜像零漂移"     python docs/contracts/sync-openapi-schemas.py --check
run "M0-6 OpenAPI 离线校验"     python -m openapi_spec_validator docs/contracts/openapi.yaml
run "M0-12 控制台字段覆盖率"    python docs/platform/_check_console_coverage.py
run "VS-C1~C3 控制台主题机检"   python docs/platform/_check_console_theme.py
run "AI-C7 旧路径清零"          python docs/contracts/_check_legacy_paths.py
run "M0-15 裁决台账完整性"      python tools/contract-check/check_ledger_entry.py
run "B4-①  归档逐字节 + 迁移覆盖" python tools/contract-check/check_archive_migration.py
run "OQ-1~5 未决问题台账完整性" python tools/contract-check/check_open_issues.py
run "RM-1~7  资源模型一致性"    python tools/contract-check/check_resource_model.py
run "CS-1~6  本地编排一致性"    python tools/contract-check/check_compose_sync.py
run "NM-1~6  迁移链一致性"      python tools/contract-check/check_migration_baseline.py
run "ID-1~5  ID 前缀一致性"     python tools/contract-check/check_id_prefixes.py
run "PM-1~4  权限矩阵一致性"    python tools/contract-check/check_permission_matrix.py
run "MC-1~7  指标目录闭集一致"  python tools/contract-check/check_metric_catalog.py
run "SS-1~6  文档规模统计一致"   python tools/contract-check/sync_doc_stats.py --check
run "RET-1~9 保留期清理一致性"   python tools/contract-check/check_retention.py
run "AC-1~8  审计动作闭集对账"    python tools/contract-check/check_audit_coverage.py
# KT-1~8：k6 压测脚本的**静态**自检（秒级，不需要 Docker，也不需要 k6 镜像）。
#
# 为什么它默认**跑**：它守的是"脚本形状"——文档 §6.2 的场景表与脚本里的场景
# 是否一致、阈值与 §7 性能基线表是否一致、稳态场景有没有用 constant-arrival-rate、
# 多租户能力有没有真的接上请求、脚本调用的端点在 openapi.yaml 里在不在。
# 这些漂移全部**不会**让 k6 报错，只会让压测"跑了一个空场景还显示成功"，
# 所以只能靠机器对着看。真正的负载实测（L-16）仍然是显式开关，见下。
run "KT-1~8  k6 脚本静态自检"    python tools/contract-check/check_k6_script.py

# ---------------------------------------------------------------- Stage 4（需 Docker）
if [ "$SKIP_DOCKER" -eq 0 ]; then
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    PG=agentvisor-pg-verify
    echo ""
    echo ">>> 启动临时 PostgreSQL 16 容器（$PG）"
    docker rm -f "$PG" >/dev/null 2>&1 || true
    docker run -d --name "$PG" \
      -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=agentvisor \
      postgres:16-alpine >/dev/null
    # 等待 PostgreSQL **真正就绪**（不能只看 pg_isready）
    #
    # 为什么不能只看 `pg_isready`：官方镜像在 initdb 阶段会起一个**临时服务器**，
    # 它只监听 unix socket、随后就被关掉。那个窗口里 `pg_isready` 会返回成功，
    # 紧接着 DDL 就撞上 "the database system is starting up" 而失败——
    # 这正是 M0-7 / M0-8 偶发变红的原因（L-15 早就踩过同一个坑）。
    #
    # 判据与 apps/api/test/live/deployment-state.live-check.ts 保持一致：
    #   ① 容器 PID 1 必须是 postgres（initdb 阶段 PID 1 是 bash）；
    #   ② 目标库能真正执行一次查询（psql select 1），而不只是"端口通"。
    PG_READY=0
    for i in $(seq 1 60); do
      if docker exec "$PG" sh -c 'test "$(cat /proc/1/comm)" = "postgres"' >/dev/null 2>&1 &&
         docker exec "$PG" psql -U postgres -d agentvisor -tAc 'select 1' >/dev/null 2>&1; then
        PG_READY=1
        break
      fi
      sleep 1
    done
    if [ "$PG_READY" -ne 1 ]; then
      echo ""
      echo ">>> 错误：PostgreSQL 容器 $PG 未在 60 秒内就绪，下面的数据库门禁会失败"
      docker logs "$PG" 2>&1 | tail -20 || true
    fi
    run "M0-7  DDL 可执行（PostgreSQL 16）" bash -c "
      set -e
      docker exec -i $PG psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 -f - \
        < docs/data/database-ddl.sql
    "
    run "M0-8  DDL 冒烟（T1~T11 + RLS-1~RLS-9）" bash -c "
      set -e
      out=\$(docker exec -i $PG psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 -f - \
        < docs/data/ddl-smoke-test.sql 2>&1)
      echo \"\$out\" | grep -E 'PASS|FAIL' || true
      # 脚本用 DO \$\$ 捕获异常，失败不中断 —— 必须解析输出中的 FAIL 关键字
      if echo \"\$out\" | grep -q 'FAIL'; then
        echo '>>> 冒烟测试存在 FAIL'
        exit 1
      fi
    "
    # 迁移链必须能独立建库：基线迁移 + 迁移 runner 的记账表
    run "NM-7  迁移链可建库（0001 基线 + 记账）" bash -c "
      set -e
      docker exec -i $PG psql -U postgres -c 'DROP DATABASE IF EXISTS agentvisor_migrated' >/dev/null
      docker exec -i $PG psql -U postgres -c 'CREATE DATABASE agentvisor_migrated' >/dev/null
      docker exec -i $PG psql -U postgres -d agentvisor_migrated -v ON_ERROR_STOP=1 -f - \
        < docs/data/migrations/0001_baseline.sql
      docker exec -i $PG psql -U postgres -d agentvisor_migrated -v ON_ERROR_STOP=1 -c \
        \"INSERT INTO schema_migrations(version, name, checksum, applied_at, execution_ms) VALUES ('0001', 'baseline', 'test', now(), 0)\"
      docker exec -i $PG psql -U postgres -d agentvisor_migrated -t -c \
        \"SELECT count(*) FROM information_schema.tables WHERE table_schema='public'\"
    "
    # ---------------------------------------------------------------------
    # 先构建工作区包：live-check 脚本 import 的是**工作区包**（@agentvisor/*），
    # 而这些包的 exports 指向 dist/index.js。
    #
    # 为什么必须在这里构建：
    #   - 全新 clone / CI 的工作区里 packages/*/dist **并不存在**（dist 被
    #     .gitignore 排除），L-18 用 ts-node 解析裸模块名（@agentvisor/logger），
    #     只能落到 node_modules → exports → dist/index.js → MODULE_NOT_FOUND；
    #   - L-9 / L-15 / L-19 用 tsx，tsx 会读根 tsconfig.json 的 paths
    #     （@agentvisor/* → packages/*/src），因此它们能直接跑源码，不受影响。
    # 构建之后 L-18 验的是**真正会被部署的那份编译产物**，
    # "运行期真实依赖联调"名副其实。
    if command -v pnpm >/dev/null 2>&1; then
      echo ""
      echo ">>> 构建工作区包（live-check 需要 packages/*/dist）"
      pnpm --filter "./packages/*" build
    fi
    # L-9：部署期望态迁移的**真实库**联调（脚本自起容器，不复用 $PG）
    if command -v pnpm >/dev/null 2>&1; then
      run "L-9  部署期望态真实库联调（TC-DEP-STATE-LIVE-1~9）" \
        pnpm exec tsx apps/api/test/live/deployment-state.live-check.ts
    else
      echo ""
      echo ">>> 跳过 L-9 真实库联调（pnpm 不可用）"
    fi
    # L-15：凭证仓储的**真实库**联调（脚本自起容器，不复用 $PG）
    if command -v pnpm >/dev/null 2>&1; then
      run "L-15 凭证真实库联调（TC-CRED-LIVE-1~14）" \
        pnpm exec tsx apps/api/test/live/credentials.live-check.ts
    else
      echo ""
      echo ">>> 跳过 L-15 凭证真实库联调（pnpm 不可用）"
    fi
    # L-18：M2 运行期的**真实依赖联调**（脚本自起 PG / Redis / MinIO 容器）
    #
    # 为什么用 `ts-node -T` 而不是 `pnpm exec tsx`：`tsx`（esbuild）**不发射**
    # `emitDecoratorMetadata`，NestJS 的构造注入拿不到 `design:paramtypes`——
    # `InvokeController` / `TaskController` 会直接报 "can't resolve dependencies"。
    # `ts-node -T`（transpileOnly）**仍然发射**，于是能驱动**真实**的 DI 图。
    if command -v pnpm >/dev/null 2>&1; then
      run "L-18 运行期真实依赖联调（TC-RUNTIME-LIVE-1~17）" \
        node node_modules/ts-node/dist/bin.js -T -P apps/api/tsconfig.json \
        apps/api/test/live/runtime.live-check.ts
    else
      echo ""
      echo ">>> 跳过 L-18 运行期联调（pnpm 不可用）"
    fi
    # L-19：告警管理的**真实库**联调（脚本自起容器，不复用 $PG）
    if command -v pnpm >/dev/null 2>&1; then
      run "L-19 告警管理真实库联调（TC-ALERT-LIVE-1~14）" \
        pnpm exec tsx apps/api/test/live/alerting.live-check.ts
    else
      echo ""
      echo ">>> 跳过 L-19 真实库联调（pnpm 不可用）"
    fi
    # L-20：告警引擎的**实栈端到端闭环**（M3-6 的硬指标判据所在）
    #
    # 为什么默认**跑**：M3-6 的判据是「规则触发 → `alerts` 实例落库 → 通知发出」，
    # 这条链路的**跨进程**部分（引擎进程 ↔ 真 Prometheus ↔ 真 PostgreSQL）
    # 只有在这条门禁上才测得到——单元层只能证明"引擎会写库"，
    # 证明不了"真实指标越限之后实例真的出现了、通知真的发出去了"。
    #
    # 脚本自起三个中间件容器（PostgreSQL 16 / Prometheus / OTel Collector），
    # **不依赖**宿主 compose 栈；再拉起**真实的 `apps/worker-alert` 子进程**
    # （跑的是源文件本身，不是复刻逻辑）。
    #
    # 耗时：引擎按**真实的 60 秒周期**跑四轮（命中 → 建实例 → 更新 → 故障），
    # 整轮约 **4~5 分钟**。周期不缩短是有意的——只有真实周期下测出来的
    # 「端到端发现时延」才是生产可用的数字。
    #
    # 用例编号：TC-ALERT-E2E-1 ~ TC-ALERT-E2E-17。
    if [ -f node_modules/tsx/dist/cli.mjs ]; then
      run "L-20 告警引擎实栈端到端闭环（TC-ALERT-E2E-1~17）"         node node_modules/tsx/dist/cli.mjs         apps/worker-alert/test/live/alert-e2e.live-check.ts
    else
      echo ""
      echo ">>> 跳过 L-20 告警实栈闭环（tsx 不可用）"
    fi
    # L-21：灰度回滚与应急吊销的**实栈演练**（M5-6 / M5-9 的硬指标判据所在）
    #
    # 为什么默认**跑**：M5-6（回滚 ≤ 5 分钟）与 M5-9（应急吊销 ≤ 5 分钟）的
    # 验收方式在 milestones §6.3 里写的就是"演练并计时"——它们**不是**单元测试
    # 能证明的东西。单元测试只能证明"调 PATCH weight=0 会把权重写成 0"，
    # 证明不了"停掉那条部署之后，真实流量真的回到旧版本上"。
    #
    # 脚本用的是**生产实现**：真实 PostgreSQL 16 + 真实 DDL + 真实 NestJS
    # HTTP 表面 + 真实仓储 + 真实审计落库 + 真实灰度选路内核
    # （`selectDeployment`）+ 真实 Agent Key 校验（argon2id）。
    # 用例编号：TC-ROLLOUT-LIVE-1 ~ TC-ROLLOUT-LIVE-9。
    #
    # 耗时：~10 秒（自起一个 PostgreSQL 容器 + 两次万级采样）。
    if [ -f node_modules/tsx/dist/cli.mjs ]; then
      run "L-21 灰度回滚与吊销演练（TC-ROLLOUT-LIVE-1~9）"         node node_modules/tsx/dist/cli.mjs         apps/api/test/live/rollout.live-check.ts
    else
      echo ""
      echo ">>> 跳过 L-21 灰度回滚与吊销演练（tsx 不可用）"
    fi
    # L-16：容量基线的**首次实测**（脚本自起容器 + 自跑 k6；耗时 ~4 分钟）
    #
    # 为什么是**显式开关**而不是默认项：
    #   ① 耗时 ~4 分钟（三个 k6 场景各跑 40~50 秒 + 一次全量构建），
    #      放进默认门禁会让每次本地跑批都等 4 分钟；
    #   ② 它需要本机**已有** `grafana/k6:latest` 镜像（脚本不主动拉镜像，
    #      拉镜像会把"跑一次压测"变成"下载几百兆"），
    #      没有该镜像的机器会直接前置失败。
    # 因此它默认**不跑**，需要时用 AGENTVISOR_RUN_CAPACITY=1 显式打开；
    # CI 的常规作业**没有**这套前置（要真实平台栈 + k6 镜像），
    # 所以 CI 守的是 k6 脚本的**静态**形状（KT-1~8，默认门禁里就有），
    # 完整负载实测由预发环境的发布流水线触发（见 docs/engineering/capacity-testing.md §9.2）。
    if [ "${AGENTVISOR_RUN_CAPACITY:-0}" = "1" ]; then
      if command -v pnpm >/dev/null 2>&1; then
        run "L-16 容量基线实测（CAP-LIVE-1~19）"           pnpm exec tsx apps/api/test/live/capacity.live-check.ts
      else
        echo ""
        echo ">>> 跳过 L-16 容量实测（pnpm 不可用）"
      fi
    else
      echo ""
      echo ">>> 跳过 L-16 容量实测（设置 AGENTVISOR_RUN_CAPACITY=1 可打开）"
    fi
    echo ""
    echo ">>> 清理临时容器 $PG"
    docker rm -f "$PG" >/dev/null 2>&1 || true
  else
    echo ""
    echo ">>> 跳过 Docker 相关门禁（Docker 不可用）"
  fi
else
  echo ""
  echo ">>> 按 --skip-docker 跳过 Docker 相关门禁"
fi

# ---------------------------------------------------------------- 本地栈自检（需**已起**的完整栈）
#
# 为什么单独一节、还要显式开关：这两项检查的对象是 `docker compose up -d`
# 起出来的**整套 17 服务栈**（Keycloak / Temporal / MinIO / OTel / …），
# 上面那节只起了一个临时 PostgreSQL 容器，两者不是一回事。
# CI 的机器上并没有这套栈，跑它只会必然失败，所以默认**不跑**。
#
#   AGENTVISOR_RUN_STACK=1 bash tools/contract-check/run_all_gates.sh
#
if [ "${AGENTVISOR_RUN_STACK:-0}" = "1" ]; then
  run "L-1  本地栈存活自检（ST-1~ST-9）"      python tools/contract-check/check_stack_up.py
  run "L-1  演示链路端到端自检（DF-1~DF-11）" python tools/contract-check/check_demo_flow.py
  run "L-1  观测读侧实栈自检（OR-1~OR-26）"    python tools/contract-check/check_observability_read.py
  run "L-1  告警管理实栈自检（AL-1~AL-23）"    python tools/contract-check/check_alerting.py
  run "L-1  指标读侧实栈自检（MR-1~MR-21）"    python tools/contract-check/check_metrics_read.py
  run "L-1  日志读侧实栈自检（LR-1~LR-20）"    python tools/contract-check/check_logs_read.py
else
  echo ""
  echo ">>> 跳过本地栈自检（设置 AGENTVISOR_RUN_STACK=1 可打开，需要已 up 的完整栈）"
fi

# ---------------------------------------------------------------- Stage 1（Node 侧）
# 说明：Node 侧门禁依赖已初始化的代码仓库（package.json + pnpm workspace）。
# 仓库已进入开发阶段（ADR-0012 Monorepo），这些门禁全部生效。
if [ ! -f package.json ]; then
  echo ""
  echo ">>> 跳过 Node 侧门禁（尚未初始化代码仓库：根目录无 package.json）"
elif command -v pnpm >/dev/null 2>&1; then
  run "S1  生成物零漂移"   pnpm codegen:check
  run "S1  ESLint"        pnpm lint
  run "S1  ESLint 插件规则自测" node tools/eslint-plugin/test/rules.test.js
  run "S1  Prettier"      pnpm format:check
  run "S1  TypeScript"    pnpm typecheck
  run "S2  构建"          pnpm build
  run "S3  单元测试"      pnpm test:unit
  run "S3  覆盖率门槛"    pnpm test:coverage
  # 前端 SPA 用 **Vitest**（Vite 原生 + jsdom），不并入 Jest（ES-43）：
  # Jest 是 Node 运行时，跑不了 DOM 环境；控制台的用例由 `vitest run` 执行。
  # 规则 CI-27：CI 与本地同源，所以这一行进了 CI 也自动生效。
  run "S3  控制台单元测试（Vitest）" pnpm --filter @agentvisor/console test
else
  echo ""
  echo ">>> 跳过 Node 侧门禁（pnpm 不可用）"
fi

echo ""
echo "======================================================================"
echo "门禁汇总：通过 $PASSED 项，失败 $FAILED 项"
echo "======================================================================"
[ "$FAILED" -eq 0 ] || exit 1
exit 0
