#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AgentVisor **保留期清理一致性校验**（RET-1 ~ RET-9）。

回答的问题：**清理作业删的东西，和文档承诺删的东西，是同一份吗？**

保留期清理是**四份真源**的合流，任意一份漂移都会造成"删错了"或"该删的没删"：

  1. `packages/retention/src/domain/cleanup-target.ts` 的 `CLEANUP_TARGETS`
     —— **代码真源**（清理哪些表、每张表按什么过期）；
  2. `packages/retention/src/domain/retention-policy.ts` 的 `RETENTION_KEYS`
     —— **代码真源**（保留期的六个键）；
  3. `docs/security/data-retention-and-masking.md` §1（六个键与默认值）、
     §4.2（各表的清理语句形态）—— **文档真源**；
  4. `docs/data/database-ddl.sql` 的 `platform_settings` 种子
     （`retention.default`）—— **数据库真源**（DM-01：清理作业读它执行）。

这四份必须**逐条一致**。漂移的后果分两种：

- 文档比代码多一张表 → 文档承诺"这条数据会被删"，但代码**从不删它**，
  于是数据无限堆积——而"数据在"和"数据早该没了"从业务视角看**完全一样**；
- 代码比文档多一张表 → 代码**删了文档没承诺要删的东西**，这是数据丢失。

## 为什么还要比对 SQL 的形状

表名集合一致**不等于**清理语句一致。这三件事必须一起成立：

- 每条 `DELETE` 都**显式**带 `tenant_id`（DM-13 / ES-54）——
  RLS 是**兜底**，不是条件；靠 RLS"顺手"过滤的删除在超管连接下会跨租户删；
- 每条 `DELETE` 都带**显式时间谓词**（DM-14）——
  唯一的例外是 `agent_config_items`（存在性谓词）；
- 分批**不用** `DELETE ... LIMIT`（PostgreSQL 不支持该语法），
  必须写成 `DELETE ... WHERE id IN (SELECT ... LIMIT n)`。

## 检查项

  RET-1  代码清理目标集合 == 文档 §4.2 的表名集合（双向）
  RET-2  每张表的保留期键：代码 == 文档 §4.2
  RET-3  每张表的过期方式（时间谓词 / 存在性谓词）：代码 == 文档 §4.2
  RET-4  无独立键的宽限期天数：代码 == 文档 §4.2
  RET-5  代码的六个保留期键 == 文档 §1 的六个键（双向）
  RET-6  文档 §1 的默认天数 == DDL 种子 `retention.default` 的天数
  RET-7  每条清理 SQL 都显式带 `tenant_id`（ES-54 / DM-13）
  RET-8  每条清理 SQL 都按子查询 `LIMIT` 分批，且**不**出现 `DELETE ... LIMIT`
  RET-9  清理审计动作 `system.retention.cleanup` 在文档 §3.4 的白名单表里

退出码：0 = 全部通过；1 = 有失败项
"""

from __future__ import annotations

import io
import json
import os
import re
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:  # pragma: no cover
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

DOC_RETENTION = os.path.join(ROOT, "docs", "security", "data-retention-and-masking.md")
DOC_DDL = os.path.join(ROOT, "docs", "data", "database-ddl.sql")
CODE_TARGET = os.path.join(ROOT, "packages", "retention", "src", "domain", "cleanup-target.ts")
CODE_POLICY = os.path.join(ROOT, "packages", "retention", "src", "domain", "retention-policy.ts")
CODE_SQL = os.path.join(
    ROOT, "packages", "retention", "src", "infrastructure", "postgres-retention-cleanup.repository.ts"
)

CHECKS = 0
FAILURES: list[str] = []


def read(path: str) -> str:
    with io.open(path, encoding="utf-8") as fh:
        return fh.read()


def check(rule: str, ok: bool, message: str) -> bool:
    """记一条检查结果并打印。"""
    global CHECKS
    CHECKS += 1
    if ok:
        print("  PASS  %-8s %s" % (rule, message))
        return True
    FAILURES.append("%s  %s" % (rule, message))
    print("  FAIL  %-8s %s" % (rule, message))
    return False


# ---------------------------------------------------------------- 文档 §1 / §4.2


def doc_section(text: str, heading: str, stop_heading: str) -> str:
    """取出两个标题之间的正文。"""
    start = text.index(heading)
    end = text.index(stop_heading, start)
    return text[start:end]


def doc_retention_keys(doc: str) -> tuple[list[str], dict[str, int]]:
    """文档 §1 的六个键与默认值。"""
    section = doc_section(doc, "## 1. 保留期配置来源", "## 2. 保留期矩阵")
    match = re.search(r"```json\s*(\{.*?\})\s*```", section, re.S)
    if match is None:
        raise SystemExit("文档 §1 找不到保留期 JSON")
    payload = json.loads(match.group(1))
    return list(payload.keys()), {k: int(v) for k, v in payload.items()}


def doc_cleanup_table(doc: str) -> list[dict[str, object]]:
    """文档 §4.2 的表格：每行一张（或两张）表。"""
    section = doc_section(doc, "### 4.2 各表的清理语句形态", "### 4.3 清理作业骨架")
    rows: list[dict[str, object]] = []
    for line in section.split("\n"):
        if not line.startswith("|"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) < 3:
            continue
        name_cell = cells[0]
        if not name_cell.startswith("`"):
            continue
        if set(name_cell.replace("`", "").strip()) <= set("- "):
            continue
        names = [n.strip() for n in name_cell.split("/")]
        # `agent_credentials_inbound` / `_outbound` —— 第二段是同族简写。
        expanded: list[str] = []
        for part in names:
            clean = part.strip("`").strip()
            if clean.startswith("_") and expanded:
                clean = expanded[-1].rsplit("_", 1)[0] + clean
            expanded.append(clean)
        key_cell = cells[1]
        condition_cell = cells[2]
        if "存在性谓词" in key_cell:
            key = None
            expiry = "orphan"
        elif "无独立键" in key_cell:
            key = None
            expiry = "time"
        else:
            key_match = re.search(r"`([a-z_]+_days)`", key_cell)
            key = key_match.group(1) if key_match else None
            expiry = "time"
        grace_match = re.search(r"宽限期\s*(\d+)\s*天", key_cell)
        grace = int(grace_match.group(1)) if grace_match else None
        for name in expanded:
            rows.append(
                {
                    "id": name,
                    "key": key,
                    "expiry": expiry,
                    "grace": grace,
                    "has_cutoff": "截止线" in condition_cell,
                }
            )
    return rows


# ---------------------------------------------------------------- 代码


def code_targets() -> list[dict[str, object]]:
    """代码的 `CLEANUP_TARGETS` 清单。"""
    src = read(CODE_TARGET)
    block = re.search(
        r"export const CLEANUP_TARGETS[^=]*=\s*\[(.*?)\n\];", src, re.S
    )
    if block is None:
        raise SystemExit("代码里找不到 CLEANUP_TARGETS")
    # 宽限期在代码里是**具名常量**（文档写死的宽限期不是平台配置），
    # 所以先把常量解析成数值，再比对。
    constants = {
        name: int(value)
        for name, value in re.findall(
            r"export const ([A-Z_]+)\s*=\s*(\d+)\s*;", src
        )
    }
    targets: list[dict[str, object]] = []
    for chunk in re.findall(r"\{[^{}]*\}", block.group(1)):
        ident = re.search(r'id:\s*"([a-z_]+)"', chunk)
        if ident is None:
            continue
        key_match = re.search(r"retention_key:\s*(null|\"[a-z_]+\")", chunk)
        key = None
        if key_match and key_match.group(1) != "null":
            key = key_match.group(1).strip('"')
        grace_match = re.search(r"grace_days:\s*([A-Z_]+|\d+)", chunk)
        grace = None
        if grace_match is not None:
            token = grace_match.group(1)
            grace = int(token) if token.isdigit() else constants.get(token)
        expiry_match = re.search(r'expiry:\s*"(time|orphan)"', chunk)
        targets.append(
            {
                "id": ident.group(1),
                "key": key,
                "grace": grace,
                "expiry": expiry_match.group(1) if expiry_match else "time",
            }
        )
    return targets


def code_retention_keys() -> list[str]:
    """代码的 `RETENTION_KEYS`。"""
    src = read(CODE_POLICY)
    block = re.search(r"export const RETENTION_KEYS\s*=\s*\[(.*?)\]\s*as const;", src, re.S)
    if block is None:
        raise SystemExit("代码里找不到 RETENTION_KEYS")
    return re.findall(r'"([a-z_]+_days)"', block.group(1))


def code_statements() -> dict[str, dict[str, object]]:
    """代码的八条清理语句。"""
    src = read(CODE_SQL)
    block = re.search(r"const CLEANUP_STATEMENTS[^=]*=\s*\{(.*?)\n\};", src, re.S)
    if block is None:
        raise SystemExit("代码里找不到 CLEANUP_STATEMENTS")
    statements: dict[str, dict[str, object]] = {}
    for match in re.finditer(
        r"(\w+):\s*\{(.*?)\n  \},", block.group(1) + "\n  },", re.S
    ):
        name = match.group(1)
        body = match.group(2)
        sql_match = re.search(r"sql:\s*`(.*?)`", body, re.S)
        if sql_match is None:
            continue
        statements[name] = {
            "sql": sql_match.group(1),
            "usesCutoff": "usesCutoff: true" in body,
        }
    return statements


# ---------------------------------------------------------------- 主流程


def main() -> int:
    doc = read(DOC_RETENTION)
    doc_keys, doc_values = doc_retention_keys(doc)
    doc_rows = doc_cleanup_table(doc)
    code_rows = code_targets()
    code_keys = code_retention_keys()
    statements = code_statements()

    print("保留期清理一致性校验")
    print("  文档 : %s" % os.path.relpath(DOC_RETENTION, ROOT))
    print("  代码 : %s" % os.path.relpath(CODE_TARGET, ROOT))
    print("")

    # ---------------------------------------------------------- RET-1 表名集合
    doc_ids = [row["id"] for row in doc_rows]
    code_ids = [row["id"] for row in code_rows]
    only_doc = sorted(set(doc_ids) - set(code_ids))
    only_code = sorted(set(code_ids) - set(doc_ids))
    check(
        "RET-1",
        not only_doc and not only_code,
        "清理目标集合一致（%d 张表）：%s%s"
        % (
            len(code_ids),
            "、".join(code_ids),
            ""
            if not only_doc and not only_code
            else "；文档多出 %s / 代码多出 %s" % (only_doc, only_code),
        ),
    )

    doc_by_id = {row["id"]: row for row in doc_rows}
    code_by_id = {row["id"]: row for row in code_rows}

    # ---------------------------------------------------------- RET-2 保留期键
    mismatched = []
    for target in code_rows:
        doc_row = doc_by_id.get(target["id"])
        if doc_row is None:
            continue
        if doc_row["key"] != target["key"]:
            mismatched.append(
                "%s：代码=%s，文档=%s" % (target["id"], target["key"], doc_row["key"])
            )
    check(
        "RET-2",
        not mismatched,
        "每张表的保留期键与文档 §4.2 一致" + ("" if not mismatched else "；" + "；".join(mismatched)),
    )

    # ------------------------------------------------------ RET-3 过期方式
    mismatched = []
    for target in code_rows:
        doc_row = doc_by_id.get(target["id"])
        if doc_row is None:
            continue
        expected = "orphan" if target["expiry"] == "orphan" else "time"
        if doc_row["expiry"] != expected:
            mismatched.append(
                "%s：代码=%s，文档=%s" % (target["id"], target["expiry"], doc_row["expiry"])
            )
    check(
        "RET-3",
        not mismatched,
        "每张表的过期方式（时间谓词 / 存在性谓词）与文档 §4.2 一致"
        + ("" if not mismatched else "；" + "；".join(mismatched)),
    )

    # -------------------------------------------------------- RET-4 宽限期
    mismatched = []
    for target in code_rows:
        doc_row = doc_by_id.get(target["id"])
        if doc_row is None:
            continue
        if doc_row["grace"] != target["grace"]:
            mismatched.append(
                "%s：代码=%s 天，文档=%s 天"
                % (target["id"], target["grace"], doc_row["grace"])
            )
    check(
        "RET-4",
        not mismatched,
        "无独立保留期键的宽限期天数与文档 §4.2 一致"
        + ("" if not mismatched else "；" + "；".join(mismatched)),
    )

    # ------------------------------------------------------ RET-5 六个键
    only_doc = sorted(set(doc_keys) - set(code_keys))
    only_code = sorted(set(code_keys) - set(doc_keys))
    check(
        "RET-5",
        not only_doc and not only_code,
        "保留期键集合一致（%d 项）：%s%s"
        % (
            len(code_keys),
            "、".join(code_keys),
            ""
            if not only_doc and not only_code
            else "；文档多出 %s / 代码多出 %s" % (only_doc, only_code),
        ),
    )

    # ---------------------------------------------- RET-6 文档 §1 == DDL 种子
    ddl = read(DOC_DDL)
    seed_match = re.search(r"'retention\.default',\s*'(\{.*?\})'", ddl, re.S)
    if seed_match is None:
        check("RET-6", False, "DDL 里找不到 retention.default 种子")
    else:
        seed = json.loads(seed_match.group(1))
        seed_keys = sorted(seed.keys())
        diff = []
        if seed_keys != sorted(doc_keys):
            diff.append("键集合不同：DDL=%s，文档=%s" % (seed_keys, sorted(doc_keys)))
        for key, value in doc_values.items():
            if int(seed.get(key, -1)) != value:
                diff.append("%s：DDL=%s，文档=%s" % (key, seed.get(key), value))
        check(
            "RET-6",
            not diff,
            "文档 §1 的保留期默认值 == DDL 种子 retention.default"
            + ("" if not diff else "；" + "；".join(diff)),
        )

    # ------------------------------------------------ RET-7 显式 tenant_id
    missing = []
    for name, statement in statements.items():
        if "tenant_id" not in str(statement["sql"]):
            missing.append(name)
    check(
        "RET-7",
        not missing and len(statements) == len(code_ids),
        "每条清理 SQL 都显式带 tenant_id（共 %d 条）%s"
        % (
            len(statements),
            "" if not missing else "；缺 tenant_id：%s" % "、".join(missing),
        ),
    )

    # ----------------------------------------------- RET-8 分批不用 DELETE LIMIT
    problems = []
    for name, statement in statements.items():
        sql = str(statement["sql"])
        head = sql.split("WHERE id IN")[0]
        if re.search(r"DELETE\s+FROM\s+[a-z_]+\s+WHERE\b.*?\bLIMIT\b", sql, re.S) and "id IN" not in sql:
            problems.append("%s：疑似 DELETE ... LIMIT" % name)
        if "LIMIT" not in sql:
            problems.append("%s：没有 LIMIT 分批" % name)
        if re.search(r"SELECT\s+\*", sql):
            problems.append("%s：出现 SELECT *" % name)
        if "id IN" not in sql:
            problems.append("%s：没有用子查询 LIMIT 形态" % name)
        if head.count("DELETE FROM") != 1:
            problems.append("%s：DELETE 语句不唯一" % name)
    check(
        "RET-8",
        not problems,
        "清理 SQL 全部按子查询 LIMIT 分批，且没有 DELETE ... LIMIT / SELECT *"
        + ("" if not problems else "；" + "；".join(problems)),
    )

    # ----------------------------------------- RET-9 审计动作在白名单表里
    action = "system.retention.cleanup"
    action_found = action in doc
    whitelist = doc_section(doc, "### 3.4 审计 `detail` 的键白名单", "## 4. 清理作业")
    detail_ok = bool(re.search(r"`table`[^|\n]*`deleted`", whitelist)) or bool(
        re.search(r"`deleted`[^|\n]*`table`", whitelist)
    )
    check(
        "RET-9",
        action_found and detail_ok,
        "清理审计动作 %s 已登记，detail 键白名单含 table / deleted" % action,
    )

    print("-" * 72)
    print("检查项：%d" % CHECKS)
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
