#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AgentVisor 迁移链一致性校验（NM-1 ~ NM-6）

  NM-1  迁移目录存在，文件名符合 `NNNN_<snake_case>.sql`，版本号从 0001 连续
  NM-2  每个迁移文件头具备 N-09 要求的六个字段
  NM-3  0001_baseline.sql 的 DDL 块与 docs/data/database-ddl.sql **逐字节一致**
  NM-4  schema_migrations 的列与迁移 runner 的 INSERT 列一一对应
  NM-5  迁移文件中不得出现 `SET LOCAL app.tenant_id`（N-05b：迁移不走 RLS 上下文）
  NM-6  迁移 runner 存在，且其记账表的列名与 NM-4 一致

为什么需要它：migration.md N-01 规定 `database-ddl.sql` 是**基线快照**、迁移链是**增量**，
两者"漂移由校验脚本在 CI 中比对"——但比对脚本此前并不存在，于是这条规则只是愿望。
本脚本把它变成确定性失败：改了 DDL 忘了同步 0001，CI 立刻红。

退出码：0 = 全部通过；1 = 有失败项
"""

import os
import re
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # pragma: no cover
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MIGRATIONS_DIR = os.path.join(ROOT, "docs", "data", "migrations")
DDL = os.path.join(ROOT, "docs", "data", "database-ddl.sql")
RUNNER = os.path.join(ROOT, "apps", "migrate", "entrypoint.sh")

NAME_RE = re.compile(r"^(\d{4})_([a-z0-9_]+)\.sql$")
BEGIN_MARK = re.compile(r"^-- >>> BEGIN DDL-BASELINE.*$", re.M)
END_MARK = re.compile(r"^-- <<< END DDL-BASELINE.*$", re.M)

# N-09 要求的迁移文件头字段
HEADER_FIELDS = [
    "-- 迁移：",
    "-- 目的：",
    "-- 关联裁决：",
    "-- 可回滚性：",
    "-- 影响表：",
    "-- 前置条件：",
]

FAILURES = []
CHECKS = 0


def check(rule, ok, msg):
    global CHECKS
    CHECKS += 1
    if not ok:
        FAILURES.append("[%s] %s" % (rule, msg))
    return ok


def read(path):
    with open(path, encoding="utf-8") as handle:
        return handle.read()


def main():
    # -------------------------------------------------------------- NM-1
    check("NM-1", os.path.isdir(MIGRATIONS_DIR), "迁移目录不存在：docs/data/migrations/")
    if not os.path.isdir(MIGRATIONS_DIR):
        return report()

    files = sorted(f for f in os.listdir(MIGRATIONS_DIR) if f.endswith(".sql"))
    check("NM-1", bool(files), "迁移目录里没有任何 .sql 迁移文件")

    versions = []
    for name in files:
        match = NAME_RE.match(name)
        if not check("NM-1", match is not None, "迁移文件名不符合 NNNN_<snake_case>.sql：%s" % name):
            continue
        versions.append((int(match.group(1)), name))

    if versions:
        expected = list(range(1, len(versions) + 1))
        actual = [v for v, _ in versions]
        check("NM-1", actual == expected, "迁移版本号必须从 0001 连续（当前 %s）" % actual)
        check("NM-1", len(set(actual)) == len(actual), "迁移版本号重复")

    # -------------------------------------------------------------- NM-2
    for _, name in versions:
        text = read(os.path.join(MIGRATIONS_DIR, name))
        for field in HEADER_FIELDS:
            check("NM-2", field in text, "%s 缺少迁移文件头字段 %s" % (name, field.strip("- ")))

    # -------------------------------------------------------------- NM-3
    baseline_path = os.path.join(MIGRATIONS_DIR, "0001_baseline.sql")
    if check("NM-3", os.path.isfile(baseline_path), "缺少基线迁移 0001_baseline.sql"):
        text = read(baseline_path)
        begin = BEGIN_MARK.search(text)
        end = END_MARK.search(text)
        if check("NM-3", begin is not None and end is not None, "0001_baseline.sql 缺少 DDL 块标记"):
            block = text[begin.end() : end.start()]
            ddl = read(DDL)
            # 块内容与基线快照逐字节一致（忽略首尾空行）
            check(
                "NM-3",
                block.strip("\n") == ddl.strip("\n"),
                "0001_baseline.sql 的 DDL 块与 docs/data/database-ddl.sql 不一致"
                "（基线改了必须同步迁移链）",
            )

    # -------------------------------------------------------------- NM-4
    if os.path.isfile(baseline_path):
        text = read(baseline_path)
        match = re.search(
            r"CREATE TABLE IF NOT EXISTS schema_migrations\s*\((.*?)\);", text, re.S
        )
        if check("NM-4", match is not None, "0001_baseline.sql 未创建 schema_migrations"):
            columns = re.findall(r"^\s{2}(\w+)\s", match.group(1), re.M)
            for column in ("version", "name", "checksum", "applied_at", "execution_ms"):
                check("NM-4", column in columns, "schema_migrations 缺少列 %s" % column)

    # -------------------------------------------------------------- NM-5
    for _, name in versions:
        text = read(os.path.join(MIGRATIONS_DIR, name))
        # 只看**可执行语句**：注释里提到 SET LOCAL 是说明，不算违规
        statements = re.sub(r"--[^\n]*", "", text)
        check(
            "NM-5",
            "SET LOCAL app.tenant_id" not in statements,
            "%s 不得包含 SET LOCAL app.tenant_id（迁移不走 RLS 租户上下文，N-05b）" % name,
        )

    # -------------------------------------------------------------- NM-6
    if check("NM-6", os.path.isfile(RUNNER), "缺少迁移 runner：apps/migrate/entrypoint.sh"):
        runner = read(RUNNER)
        insert = re.search(
            r"INSERT INTO schema_migrations\s*\((.*?)\)\s*VALUES", runner, re.S
        )
        if check("NM-6", insert is not None, "runner 未向 schema_migrations 写入记录"):
            columns = [c.strip() for c in insert.group(1).split(",")]
            for column in ("version", "checksum", "applied_at", "execution_ms"):
                check("NM-6", column in columns, "runner 的 INSERT 缺少列 %s" % column)
        check(
            "NM-6",
            "MIGRATIONS_DIR" in runner,
            "runner 未定义 MIGRATIONS_DIR（迁移目录不可硬编码）",
        )

    return report()


def report():
    if FAILURES:
        print("迁移链一致性校验：%d 项失败（检查 %d 项）" % (len(FAILURES), CHECKS))
        for item in FAILURES:
            print("  FAIL  " + item)
        return 1
    print("迁移链一致性校验：通过 %d 项检查" % CHECKS)
    return 0


if __name__ == "__main__":
    sys.exit(main())
