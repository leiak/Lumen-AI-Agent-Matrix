#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AgentVisor ID 前缀一致性校验（ID-1 ~ ID-5）

三处事实必须逐字一致：
  1. docs/data/database-ddl.sql   —— 表的 `id` 列 CHECK 约束里的前缀
  2. docs/glossary.md §7           —— ID 前缀表（唯一真源）
  3. packages/protocol/src/ids.ts  —— 代码里的 `ID_PREFIX` 常量

为什么需要它：M0-10 要求"DDL 全部 id 列的 CHECK 与术语表 §7 前缀表完全一致"，
但此前只有**人工比对**——开发期就出现过代码里写 `ten_`、DDL 里是 `tn_` 的漂移
（租户表的前缀）。人工比对挡不住下一次漂移，本脚本把它变成确定性失败。

检查项：
  ID-1  DDL 里的每张带前缀的表，都在术语表 §7 的**同一行**登记，且前缀一致
  ID-2  术语表 §7 登记的每张表都真实存在于 DDL
  ID-3  代码 `ID_PREFIX` 的每个前缀值都在术语表 §7 内
  ID-4  术语表 §7 中所有**落库**的前缀都在代码 `ID_PREFIX` 内，且取值一致
  ID-5  DDL 里没有两张不同的表共用同一个前缀（`cred_` 的两表共用是文档化例外）

退出码：0 = 通过；1 = 有失败项
"""

from __future__ import annotations

import io
import os
import re
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # pragma: no cover
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DDL = os.path.join(ROOT, "docs", "data", "database-ddl.sql")
GLOSSARY = os.path.join(ROOT, "docs", "glossary.md")
IDS_TS = os.path.join(ROOT, "packages", "protocol", "src", "ids.ts")

# DDL 里一个表的定义块
TABLE_RE = re.compile(r"CREATE TABLE IF NOT EXISTS (\w+)\s*\((.*?)\n\);", re.S)
# id 列上的前缀 CHECK
PREFIX_RE = re.compile(r"id\s+TEXT\s+PRIMARY KEY CHECK \(id ~ '\^([a-z]+_)")
# 术语表 §7 的一行：| `tn_` | 租户 | `tenants` |
GLOSSARY_ROW_RE = re.compile(r"^\|\s*`([a-z]+_)`\s*\|(.*?)\|(.*?)\|\s*$")
# 代码里的 ID_PREFIX 常量
CODE_PREFIX_RE = re.compile(r'^\s*([a-z_]+):\s*"([a-z]+_)",\s*$', re.M)

# 落库但没有前缀 CHECK 的表（纯追加流水表，文档化例外）
NO_PREFIX_TABLES = {"agent_health_evidence"}

# 允许两张表共用一个前缀（凭证入向/出向共用 `cred_`）
SHARED_PREFIX_TABLES = {"cred_": {"agent_credentials_inbound", "agent_credentials_outbound"}}

FAILURES: list[str] = []
CHECKS = 0


def read(path: str) -> str:
    with io.open(path, encoding="utf-8") as handle:
        return handle.read()


def check(rule: str, ok: bool, msg: str) -> bool:
    global CHECKS
    CHECKS += 1
    if not ok:
        FAILURES.append("[%s] %s" % (rule, msg))
    return ok


def ddl_prefixes() -> dict[str, str]:
    """表名 → 前缀。"""
    text = read(DDL)
    out: dict[str, str] = {}
    for name, body in TABLE_RE.findall(text):
        match = PREFIX_RE.search(body)
        if match:
            out[name] = match.group(1)
    return out


def glossary_rows() -> dict[str, list[str]]:
    """前缀 → 该前缀登记的表清单。"""
    text = read(GLOSSARY)
    start = text.index("## 7. ID 前缀表")
    end = text.index("\n## ", start + 10)
    section = text[start:end]
    out: dict[str, list[str]] = {}
    for line in section.split("\n"):
        match = GLOSSARY_ROW_RE.match(line.strip())
        if not match:
            continue
        prefix, _entity, tables_cell = match.groups()
        tables = re.findall(r"`([a-z_]+)`", tables_cell)
        out[prefix] = tables
    return out


def code_prefixes() -> dict[str, str]:
    """代码里的前缀名 → 前缀值。"""
    text = read(IDS_TS)
    start = text.index("export const ID_PREFIX = {")
    end = text.index("} as const;", start)
    return dict(CODE_PREFIX_RE.findall(text[start:end]))


def main() -> int:
    ddl = ddl_prefixes()
    gloss = glossary_rows()
    code = code_prefixes()

    if not ddl:
        print("未能从 DDL 解析出任何带前缀的表")
        return 1
    if not gloss:
        print("未能从术语表 §7 解析出任何前缀行")
        return 1

    # ---------------------------------------------------------- ID-1
    for table, prefix in sorted(ddl.items()):
        if table in NO_PREFIX_TABLES:
            continue
        tables = gloss.get(prefix)
        if tables is None:
            check("ID-1", False, "DDL 表 %s 使用前缀 %s，但术语表 §7 没有登记该前缀" % (table, prefix))
            continue
        check(
            "ID-1",
            table in tables,
            "DDL 表 %s（前缀 %s）未登记在术语表 §7 的 %s 行" % (table, prefix, prefix),
        )

    # ---------------------------------------------------------- ID-2
    ddl_tables = set(ddl) | NO_PREFIX_TABLES
    for prefix, tables in sorted(gloss.items()):
        for table in tables:
            if table not in ddl_tables:
                check("ID-2", False, "术语表 §7 登记的表 %s（前缀 %s）在 DDL 中不存在" % (table, prefix))

    # ---------------------------------------------------------- ID-3
    for name, value in sorted(code.items()):
        check(
            "ID-3",
            value in gloss,
            "代码 ID_PREFIX.%s = %s 不在术语表 §7 的前缀表内" % (name, value),
        )

    # ---------------------------------------------------------- ID-4
    ddl_prefix_set = set(ddl.values())
    for prefix, tables in sorted(gloss.items()):
        if prefix not in ddl_prefix_set:
            continue  # tr_ / req_ 等运行时前缀不落库
        matched = [name for name, value in code.items() if value == prefix]
        check(
            "ID-4",
            len(matched) == 1,
            "落库前缀 %s 在代码 ID_PREFIX 中出现 %d 次（应恰好 1 次）" % (prefix, len(matched)),
        )

    # ---------------------------------------------------------- ID-5
    by_prefix: dict[str, set[str]] = {}
    for table, prefix in ddl.items():
        by_prefix.setdefault(prefix, set()).add(table)
    for prefix, tables in sorted(by_prefix.items()):
        if len(tables) <= 1:
            continue
        allowed = SHARED_PREFIX_TABLES.get(prefix)
        check(
            "ID-5",
            allowed is not None and tables == allowed,
            "前缀 %s 被 %s 共用，必须是文档化例外 %s" % (prefix, "、".join(sorted(tables)), allowed),
        )

    print("=" * 72)
    print("ID 前缀一致性校验")
    print("=" * 72)
    print("DDL 带前缀表：%d 张（无前缀例外：%s）" % (len(ddl), "、".join(sorted(NO_PREFIX_TABLES))))
    print("术语表 §7 前缀：%d 个" % len(gloss))
    print("代码 ID_PREFIX：%d 项" % len(code))
    print("检查项：%d" % CHECKS)
    print("-" * 72)
    if FAILURES:
        for item in FAILURES:
            print("  FAIL  %s" % item)
        print("-" * 72)
        print("结论：FAIL")
        return 1
    print("结论：PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
