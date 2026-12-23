#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
生成 api-index.md §4 的 65 行 operation 总表，并原地替换文档中的
<!-- TABLE:OPERATIONS --> 标记。

真源：
  - 端点形状      docs/contracts/openapi.yaml
  - 权限点        docs/security/roles-permissions.md §3 矩阵
  - 主体/幂等/限流 本脚本内的显式映射表（映射规则在 api-index.md §3/§5/§7 中声明）

用法：python docs/contracts/_gen_api_index_table.py
"""
from __future__ import annotations

import io
import os
import re
import sys

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
OPENAPI = os.path.join(HERE, "openapi.yaml")
ROLES = os.path.join(ROOT, "docs", "security", "roles-permissions.md")
TARGET = os.path.join(HERE, "api-index.md")

METHODS = ("get", "post", "put", "patch", "delete", "head", "options")

# ---- 主体映射（api-index.md §3.1） ----
SUBJECT_AGENT_ONLY = {"heartbeat", "reportStatus", "reportAgentEvent"}
SUBJECT_AGENT_USER = {"getAgentConfig"}
SUBJECT_BOOTSTRAP_USER = {"registerAgent", "validateManifest"}

# ---- 幂等（api-index.md §5） ----
IDEMPOTENT = {"registerAgent", "invokeAgent"}

# ---- 限流维度增量（api-index.md §7） ----
EXTRA_DIMS = {
    "invokeAgent": ["D2", "D4"],
    "invokeAgentStream": ["D2", "D3"],
    "debugAgent": ["D2"],
    "streamEvents": ["D3"],
    "registerAgent": ["D5"],
    "createAgentVersion": ["D5"],
}
DIM_ORDER = ["D1", "D2", "D3", "D4", "D5", "D6"]


def load_yaml(path):
    with io.open(path, encoding="utf-8") as fh:
        return yaml.safe_load(fh)


def collect_operations(spec):
    """按 OpenAPI 文档顺序展开 operation。"""
    ops = []
    for path, item in (spec.get("paths") or {}).items():
        shared = item.get("parameters") or []
        for method in METHODS:
            op = item.get(method)
            if not isinstance(op, dict):
                continue
            params = list(shared) + list(op.get("parameters") or [])
            names = []
            for p in params:
                if isinstance(p, dict):
                    if "$ref" in p:
                        names.append(p["$ref"].rsplit("/", 1)[-1])
                    elif "name" in p:
                        names.append(p["name"])
            ops.append({
                "operationId": op.get("operationId"),
                "method": method.upper(),
                "path": path,
                "params": names,
                "has_body": "requestBody" in op,
            })
    return ops


def parse_roles():
    """从 roles-permissions.md §3 矩阵解析 operationId -> 权限点、行号。"""
    out = {}
    with io.open(ROLES, encoding="utf-8") as fh:
        for line in fh:
            m = re.match(r"^\|\s*(\d+)\s*\|\s*`([A-Za-z]+)`\s*\|", line)
            if not m:
                continue
            num = int(m.group(1))
            oid = m.group(2)
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            if len(cells) < 4:
                continue
            perm = cells[3]
            if perm.startswith("`") and perm.endswith("`"):
                perm = perm.strip("`")
            out[oid] = {"num": num, "perm": perm}
    return out


def subject_of(opid):
    if opid in SUBJECT_AGENT_ONLY:
        return "Agent"
    if opid in SUBJECT_AGENT_USER:
        return "Agent + User"
    if opid in SUBJECT_BOOTSTRAP_USER:
        return "Bootstrap + User"
    return "User"


def dims_of(op):
    opid = op["operationId"]
    dims = ["D1"]
    if op["has_body"]:
        dims.append("D6")
    dims.extend(EXTRA_DIMS.get(opid, []))
    return [d for d in DIM_ORDER if d in dims]


def find_header_line(lines):
    """定位 §4 操作总表的表头行下标；找不到返回 None。

    按**单元格内容**判定（首格为 `#`、次格为 `operationId`），不按整行字面量。
    """
    for i, line in enumerate(lines):
        if not line.lstrip().startswith("|"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) >= 8 and cells[0] == "#" and cells[1] == "operationId":
            return i
    return None


def main():
    spec = load_yaml(OPENAPI)
    ops = collect_operations(spec)
    roles = parse_roles()

    problems = []
    if len(ops) != 65:
        problems.append("OpenAPI operation 数 = %d，期望 65" % len(ops))
    if len(roles) != 65:
        problems.append("roles-permissions 矩阵行数 = %d，期望 65" % len(roles))

    openapi_ids = [o["operationId"] for o in ops]
    role_ids = sorted(roles, key=lambda k: roles[k]["num"])
    if set(openapi_ids) != set(role_ids):
        problems.append(
            "operationId 集合不一致：仅 OpenAPI 有 %s；仅矩阵有 %s"
            % (sorted(set(openapi_ids) - set(role_ids)), sorted(set(role_ids) - set(openapi_ids)))
        )
    if len(set(openapi_ids)) != len(openapi_ids):
        problems.append("OpenAPI 中存在重复 operationId")

    # 分页端点集合（用于交叉校验）
    paged = [o["operationId"] for o in ops if "page" in o["params"] and "pageSize" in o["params"]]
    if len(paged) != 13:
        problems.append("分页 operation 数 = %d，期望 13：%s" % (len(paged), paged))

    rows = []
    for o in ops:
        opid = o["operationId"]
        r = roles.get(opid)
        if r is None:
            continue
        perm = r["perm"] if r["perm"] else "—"
        rows.append("| %d | `%s` | `%s %s` | %s | `%s` | %s | %s | %s |" % (
            r["num"], opid, o["method"], o["path"], subject_of(opid), perm,
            "是" if opid in IDEMPOTENT else "—",
            "是" if opid in paged else "—",
            " · ".join(dims_of(o)),
        ))

    rows.sort(key=lambda line: int(line.split("|")[1].strip()))

    table = (
        "| # | operationId | METHOD + 路径 | 认证主体 | 权限点 | 幂等 | 分页 | 限流维度 |\n"
        "|---|---|---|---|---|---|---|---|\n"
        + "\n".join(rows) + "\n"
    )

    with io.open(TARGET, encoding="utf-8") as fh:
        doc = fh.read()
    marker = "<!-- TABLE:OPERATIONS -->"
    if marker in doc:
        doc = doc.replace(marker, table.rstrip("\n"))
    else:
        # 幂等重跑：替换既有表格（表头行 + 紧随其后的所有数据行）。
        # 表头**不能**按整行字面匹配——prettier 会重排列宽，改动任何一列的宽度都会让
        # 字面匹配失效（此前正是因此报"未找到表格占位符"）。改为按**单元格内容**定位。
        lines = doc.split("\n")
        start = find_header_line(lines)
        if start is None:
            sys.stderr.write("未找到表格标记或表头：%s\n" % marker)
            return 2
        end = start + 1
        while end < len(lines) and lines[end].startswith("|") and lines[end].rstrip().endswith("|"):
            end += 1
        new_table = table.rstrip("\n").split("\n")
        lines[start:end] = new_table
        doc = "\n".join(lines)
    with io.open(TARGET, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(doc)

    print("已写入 %d 行" % len(rows))
    if problems:
        for p in problems:
            sys.stderr.write("PROBLEM: %s\n" % p)
        return 1
    print("三方一致：openapi == roles-permissions == api-index")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
