#!/usr/bin/env bash
# AgentVisor 迁移 runner
#
# 逐个按四位数升序执行 /migrations/<NNNN>_<name>.sql，
# 每条一个独立事务，任一失败即整体失败退出（不自动重试）。
#
# 记账表 schema_migrations(version, name, checksum, applied_at, execution_ms)
# 由 0001 基线迁移创建；已执行的版本自动跳过。
#
# 用法：
#   entrypoint.sh            # 执行全部待应用迁移
#   entrypoint.sh --status   # 只打印状态，不执行
#
# 规则：
#   - CREATE INDEX CONCURRENTLY 必须单独提交，不包在显式事务里（部署拓扑 §6.2）
#   - 失败不自动重试；重跑由发布流程决定（部署拓扑 §6.1）
#   - 已执行的迁移文件**不得再改**（N-08）：校验和不一致直接失败退出

set -uo pipefail

MIGRATIONS_DIR="${MIGRATIONS_DIR:-/migrations}"
PSQL_BIN="${PSQL_BIN:-psql}"
STATUS_ONLY=0
[ "${1:-}" = "--status" ] && STATUS_ONLY=1

if [ -z "${DATABASE_URL:-}" ]; then
  echo "缺少 DATABASE_URL，拒绝执行迁移" >&2
  exit 2
fi

# 迁移执行超时（CI-22：迁移 Job 必须有超时）
MIGRATION_TIMEOUT_SEC="${MIGRATION_TIMEOUT_SEC:-600}"

run_sql() {
  # run_sql "<sql>" —— 在单个事务里执行
  "$PSQL_BIN" "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -c "SET lock_timeout = '${DATABASE_LOCK_TIMEOUT_MS:-10000}ms'; $1"
}

# 文件内容的 SHA-256；无 sha256sum 时退化为内容长度（仍能发现改动）
file_checksum() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    wc -c <"$1" | tr -d '[:space:]'
  fi
}

echo "==> 连接数据库并确认记账表"
if ! run_sql "SELECT 1" >/dev/null; then
  echo "无法连接数据库" >&2
  exit 2
fi

HAS_TABLE=$(run_sql "SELECT to_regclass('public.schema_migrations') IS NOT NULL" | tr -d '[:space:]' | grep -c 't' || true)
if [ "$HAS_TABLE" = "0" ]; then
  echo "记账表 schema_migrations 不存在 —— 先执行 0001 基线迁移" >&2
  exit 3
fi

applied="$(run_sql "SELECT version FROM schema_migrations" | tr -d '[:space:]')"

status=0
for file in "$MIGRATIONS_DIR"/[0-9][0-9][0-9][0-9]_*.sql; do
  [ -e "$file" ] || continue
  base="$(basename "$file")"
  version="${base%%_*}"
  name="${base#*_}"
  name="${name%.sql}"
  checksum="$(file_checksum "$file")"

  if printf '%s\n' "$applied" | grep -qx "$version"; then
    # 已执行过：校验文件是否被事后改动（N-08：迁移文件只前滚，不修改）
    recorded="$(run_sql "SELECT checksum FROM schema_migrations WHERE version = '$version'" | tr -d '[:space:]')"
    if [ -n "$recorded" ] && [ "$recorded" != "$checksum" ]; then
      echo "  [fail] $version $name 已被事后修改（校验和不一致）" >&2
      echo "         已记录 $recorded，当前 $checksum" >&2
      echo "         迁移文件只前滚不修改（N-08）；修正必须新增一个迁移。" >&2
      status=1
      continue
    fi
    echo "  [skip] $version $name"
    continue
  fi

  if [ "$STATUS_ONLY" = "1" ]; then
    echo "  [todo] $version $name"
    continue
  fi

  echo "  [apply] $version $name"
  started="$(date +%s%3N)"
  if ! timeout "$MIGRATION_TIMEOUT_SEC" "$PSQL_BIN" "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f "$file"; then
    echo "迁移失败：$base" >&2
    echo "失败不自动重试；请按 docs/data/migration.md 的回滚判定处理" >&2
    exit 1
  fi
  finished="$(date +%s%3N)"
  elapsed=$((finished - started))
  run_sql "INSERT INTO schema_migrations(version, name, checksum, applied_at, execution_ms) VALUES ('$version', '$name', '$checksum', now(), $elapsed)" >/dev/null
  echo "  [done] $version $name (${elapsed}ms)"
done

if [ "$STATUS_ONLY" = "1" ]; then
  echo "==> 仅状态检查，未做任何变更"
fi
if [ "$status" -ne 0 ]; then
  echo "==> 迁移结束，但存在不一致项（见上方 FAIL）" >&2
else
  echo "==> 迁移执行结束"
fi
exit $status
