#!/usr/bin/env python3
"""权限矩阵一致性校验（PM-1 ~ PM-4）。

**为什么需要它**：角色 → 权限点的真源是 `docs/security/roles-permissions.md`，
但**运行时判定**发生在 `packages/tenancy/src/index.ts` 的 `ROLE_PERMISSIONS` 常量里。
两侧都是"看起来对"的表，于是漂移不会报错——只是让权限判定悄悄失真。

这不是假想问题：本门禁建立之前，代码里用的是

    角色      owner / admin / operator / viewer / invoker   （5 个，且名字与文档不同）
    权限点    agent:read / agent:write / …                  （20 个，缩写版）

而文档定义的是

    角色      project_owner / project_admin / developer / operator / invoker / viewer
    权限点    53 个（`agent:register` / `agent:version_read` / …）

于是 `developer` 这个角色**在代码里根本不存在**——"开发者可以注册智能体"这条规则
在实现层失效，而且没有任何测试会发现。

本脚本把两侧**逐条比对**：

    PM-1  §2 全量权限点表  == 代码 `PermissionPoint` 联合 + `ALL_PERMISSION_POINTS`
    PM-2  §6 角色 × 权限点矩阵 == 代码 `ROLE_PERMISSIONS`（逐角色集合相等）
    PM-3  角色闭集 == 术语表 §5 == DDL `project_members.role` 的 CHECK 约束
    PM-4  §3 全量权限矩阵里每个 operation 的"所需权限点"都在 §2 登记（无悬空权限点）

用法：

    python tools/contract-check/check_permission_matrix.py
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

# Windows 控制台默认 GBK——脚本里要打 `✓` / `↔` 这类字符，
# 不显式切 UTF-8 就会在**打印汇总行**时抛 UnicodeEncodeError
# （门禁里由 run_all_gates.sh 统一设 PYTHONIOENCODING=utf-8，
# 但单独运行本脚本时也必须能跑）。
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # pragma: no cover
    pass

ROOT = Path(__file__).resolve().parents[2]
DOC = ROOT / "docs" / "security" / "roles-permissions.md"
GLOSSARY = ROOT / "docs" / "glossary.md"
DDL = ROOT / "docs" / "data" / "database-ddl.sql"
CODE = ROOT / "packages" / "tenancy" / "src" / "index.ts"

# 角色闭集的规范顺序（与 §1 的表格顺序一致）。
ROLES = [
    "project_owner",
    "project_admin",
    "developer",
    "operator",
    "invoker",
    "viewer",
]

PERMISSION_RE = re.compile(r"^[a-z_]+:[a-z_]+$")
ROLE_RE = re.compile(r"^[a-z_]+$")


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def section(text: str, start_marker: str, end_marker: str) -> str:
    start = text.find(start_marker)
    if start < 0:
        raise SystemExit(f"[FAIL] 找不到小节起点：{start_marker}")
    end = text.find(end_marker, start)
    if end < 0:
        raise SystemExit(f"[FAIL] 找不到小节终点：{end_marker}")
    return text[start:end]


def table_rows(text: str) -> list[list[str]]:
    """取表格正文行（跳过表头与分隔行），按 | 切分并去空白。"""
    rows = []
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped.startswith("|"):
            continue
        cells = [c.strip() for c in stripped.strip("|").split("|")]
        if all(set(c) <= set("-: ") for c in cells):
            continue
        rows.append(cells)
    return rows


def doc_permission_points(text: str) -> list[str]:
    """§2 全量权限点表里的权限点（有序、去重）。"""
    sec2 = section(text, "### 2.1 项目 / 环境 / 成员", "## 3. 全量权限矩阵")
    points: list[str] = []
    for cells in table_rows(sec2):
        if not cells:
            continue
        candidate = cells[0].strip("`")
        if PERMISSION_RE.match(candidate) and candidate not in points:
            points.append(candidate)
    return points


def doc_role_matrix(text: str) -> dict[str, list[str]]:
    """§6 角色 × 权限点速查表 → {角色: [权限点...]}。"""
    sec6 = section(text, "## 6. 角色 × 权限点速查", "\n## ")
    header: list[str] | None = None
    matrix: dict[str, list[str]] = {role: [] for role in ROLES}
    for cells in table_rows(sec6):
        if not cells:
            continue
        first = cells[0].strip("`")
        if header is None:
            # 表头行：第二列起是角色名
            header = [c.strip("`") for c in cells[1:]]
            missing = [role for role in ROLES if role not in header]
            if missing:
                raise SystemExit(
                    f"[FAIL] §6 速查表缺少角色列：{missing}（实际表头 {header}）"
                )
            continue
        if not PERMISSION_RE.match(first):
            continue
        for index, cell in enumerate(cells[1:]):
            if index >= len(header):
                break
            role = header[index]
            if role not in matrix:
                continue
            # 单元格可能带脚注标记（`✓※` = 有条件授予，见 §6 表下的注释）。
            # **带标记也算授予**——否则脚注会把权限点从矩阵里悄悄抹掉，
            # 门禁就再也发现不了"文档有、代码没有"的漂移。
            #
            # 这不是假想问题：`✓※` 曾经把 `invoker` 的 `call:read` 抹掉，
            # 于是代码里少了 `call:read` 也能"通过"门禁，
            # 而 RP-06 的数据范围过滤实际上**永远不会被触发**。
            if cell[:1] in ("✓", "✔", "√"):
                matrix[role].append(first)
    if header is None:
        raise SystemExit("[FAIL] §6 速查表未找到表头行")
    return matrix


def code_permission_points(text: str) -> list[str]:
    """代码里的 `PermissionPoint` 联合成员（有序、去重）。"""
    match = re.search(r"export type PermissionPoint =(.*?);", text, re.S)
    if match is None:
        raise SystemExit("[FAIL] 代码里找不到 `export type PermissionPoint`")
    points: list[str] = []
    for literal in re.findall(r'"([a-z_]+:[a-z_]+)"', match.group(1)):
        if literal not in points:
            points.append(literal)
    return points


def code_all_permission_points(text: str) -> list[str]:
    """代码里的 `ALL_PERMISSION_POINTS` 数组成员（有序、去重）。"""
    match = re.search(
        r"export const ALL_PERMISSION_POINTS[^=]*=\s*\[(.*?)\];", text, re.S
    )
    if match is None:
        raise SystemExit("[FAIL] 代码里找不到 `ALL_PERMISSION_POINTS`")
    points: list[str] = []
    for literal in re.findall(r'"([a-z_]+:[a-z_]+)"', match.group(1)):
        if literal not in points:
            points.append(literal)
    return points


def code_role_matrix(text: str) -> dict[str, list[str]]:
    """代码里的 `ROLE_PERMISSIONS` → {角色: [权限点...]}。"""
    match = re.search(
        r"export const ROLE_PERMISSIONS[^=]*=\s*\{(.*?)\n\};", text, re.S
    )
    if match is None:
        raise SystemExit("[FAIL] 代码里找不到 `ROLE_PERMISSIONS`")
    body = match.group(1)
    matrix: dict[str, list[str]] = {}
    for role in ROLES:
        role_match = re.search(rf"\b{role}:\s*\[(.*?)\]", body, re.S)
        if role_match is None:
            raise SystemExit(f"[FAIL] 代码里 `ROLE_PERMISSIONS` 缺少角色 {role}")
        points: list[str] = []
        for literal in re.findall(r'"([a-z_]+:[a-z_]+)"', role_match.group(1)):
            if literal not in points:
                points.append(literal)
        matrix[role] = points
    return matrix


def glossary_roles(text: str) -> list[str]:
    """术语表 §5 的角色闭集。"""
    sec5 = section(text, "## 5. 角色", "\n## ")
    found = [role for role in re.findall(r"`([a-z_]+)`", sec5) if ROLE_RE.match(role)]
    ordered: list[str] = []
    for role in found:
        if role not in ordered:
            ordered.append(role)
    return ordered


def ddl_roles(text: str) -> list[str]:
    """DDL `project_members.role` 的 CHECK 约束里的角色闭集。"""
    match = re.search(
        r"role\s+TEXT NOT NULL\s*\n\s*CHECK \(role IN \((.*?)\)\)", text, re.S
    )
    if match is None:
        raise SystemExit("[FAIL] DDL 里找不到 `project_members.role` 的 CHECK 约束")
    roles: list[str] = []
    for literal in re.findall(r"'([a-z_]+)'", match.group(1)):
        if literal not in roles:
            roles.append(literal)
    return roles


def doc_operation_permissions(text: str) -> list[str]:
    """§3 全量权限矩阵里每个 operation 的"所需权限点"列。"""
    sec3 = section(text, "## 3. 全量权限矩阵", "## 4.")
    points: list[str] = []
    for cells in table_rows(sec3):
        if len(cells) < 4:
            continue
        candidate = cells[3].strip("`")
        if PERMISSION_RE.match(candidate) and candidate not in points:
            points.append(candidate)
    return points


def main() -> int:
    doc_text = read(DOC)
    code_text = read(CODE)

    failures: list[str] = []

    doc_points = doc_permission_points(doc_text)
    code_points = code_permission_points(code_text)
    code_all_points = code_all_permission_points(code_text)

    # PM-1：权限点集合三方一致 -----------------------------------------------
    missing_in_code = [p for p in doc_points if p not in code_points]
    extra_in_code = [p for p in code_points if p not in doc_points]
    if missing_in_code:
        failures.append(f"PM-1 代码缺少权限点：{missing_in_code}")
    if extra_in_code:
        failures.append(f"PM-1 代码多出权限点：{extra_in_code}")
    if sorted(code_all_points) != sorted(code_points):
        failures.append(
            "PM-1 `ALL_PERMISSION_POINTS` 与 `PermissionPoint` 联合不一致："
            f"差集 {set(code_all_points) ^ set(code_points)}"
        )

    # PM-2：角色矩阵逐角色相等 -----------------------------------------------
    doc_matrix = doc_role_matrix(doc_text)
    code_matrix = code_role_matrix(code_text)
    for role in ROLES:
        doc_set = set(doc_matrix[role])
        code_set = set(code_matrix[role])
        if doc_set != code_set:
            failures.append(
                f"PM-2 角色 `{role}` 的权限矩阵不一致："
                f"文档多 {sorted(doc_set - code_set)}；代码多 {sorted(code_set - doc_set)}"
            )

    # PM-3：角色闭集三方一致 -----------------------------------------------
    g_roles = glossary_roles(read(GLOSSARY))
    d_roles = ddl_roles(read(DDL))
    if sorted(g_roles) != sorted(ROLES):
        failures.append(f"PM-3 术语表 §5 的角色闭集与预期不符：{g_roles}")
    if sorted(d_roles) != sorted(ROLES):
        failures.append(f"PM-3 DDL 的 role CHECK 角色闭集与预期不符：{d_roles}")
    if sorted(g_roles) != sorted(d_roles):
        failures.append(f"PM-3 术语表 §5 与 DDL 的角色闭集不一致")

    # PM-4：§3 的权限点无悬空 -----------------------------------------------
    for point in doc_operation_permissions(doc_text):
        if point not in doc_points:
            failures.append(f"PM-4 §3 权限矩阵引用了 §2 未登记的权限点：{point}")

    if failures:
        print("[FAIL] 权限矩阵一致性校验未通过：")
        for failure in failures:
            print(f"       - {failure}")
        return 1

    print(
        f"[OK]    权限矩阵一致：{len(ROLES)} 角色 × {len(doc_points)} 权限点；"
        "文档 §2 / §6 ↔ 代码 `PermissionPoint` / `ROLE_PERMISSIONS` ↔ 术语表 §5 ↔ DDL CHECK 全部对齐"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
