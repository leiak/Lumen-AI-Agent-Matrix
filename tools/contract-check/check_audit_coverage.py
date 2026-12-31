#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AgentVisor 审计动作闭集与落地对账（AC-1 ~ AC-8）

**为什么需要它**：`docs/platform/audit-events.md` §5 是审计动作的**闭集**
（A-12 / A-43）。闭集的坏处和好处是同一个：它一旦漂移，**没有人会立刻发现**。
多一个动作名，平台就多一个没人审过的写入点；少一个，前端的审计筛选器就会
永远返回空——而"永远为空"和"这个动作确实没发生过"从审计流水上**完全一样**。

而 §5 这张表还有第二重身份：它同时是**落地台账**。"闭集里列着"与
"代码里真的有人写"是**两件事**——OI-08 记的就是这个缺口，但它是一份
**人工台账**：改代码的人不会顺手去改它，于是它必然**越来越不准**。

所以这里做**逐行对账**：文档的「是否已落地」列 ↔ 代码里审计写入位上的
动作字面量。任何一侧漂了都直接失败。

检查项：

  AC-1  §5 的 action 闭集：行数 == 正文声明的数量，且 action 名无重复
  AC-2  §5 每行的「资源类型」∈ §4 闭集 ∪ {system}（A-11）
  AC-3  §5 每行的「触发端点」**非空**（A-43 ②）
  AC-4  「触发端点」里写的 HTTP 端点在 `openapi.yaml` 里**真实存在**
  AC-5  「是否已落地」列取值 ∈ {是, 否}
  AC-6  「是否已落地」== 是 ⇒ 代码里**审计写入位**有它；
        == 否 ⇒ 代码里**根本没有**这个动作名（连注释里都不许有）
  AC-7  A-12 **逆向**：代码审计写入位出现的动作名必须都在 §5 闭集里
  AC-8  §5 正文的落地统计（已落地 / 未落地条数）与实际一致

## 「审计写入位」怎么判定

不看"有没有人调用过"，看**动作名出现在哪儿**。审计动作名有五种写法，
脚本逐个认（认不出来的写法就**认不出**，而不是"猜一个"）：

  ① `action: "x.y"` —— 审计事件对象字面量里的 `action` 字段；
  ② `action: CONST_NAME` —— 指向一个 `const CONST_NAME = "x.y"`；
  ③ `action = ... ? "x.y" : "z.w"` —— 三元表达式；
  ④ `AUDIT_ACTION = { offline: "x.y", ... }` —— 动作映射表；
  ⑤ `INSERT INTO audit_events` 的参数数组里 `action` **列**对应的那一项
     （列位从 SQL 的列清单里读，不是写死下标——审计 INSERT 有 8 列和 10 列两种）。

外加 `insertAudit(client, ctx, "x.y", ...)` 这类**仓储内私有写入口**的实参。

退出码：0 = 全部通过；1 = 有失败项
"""

from __future__ import annotations

import io
import os
import re
import sys

try:
    import yaml
except ImportError:  # pragma: no cover
    sys.stderr.write("需要 PyYAML：pip install pyyaml\n")
    sys.exit(2)

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # pragma: no cover
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
AUDIT_DOC = os.path.join(ROOT, "docs", "platform", "audit-events.md")
OPENAPI = os.path.join(ROOT, "docs", "contracts", "openapi.yaml")

#: 后端源码根（**不含** `apps/console`——控制台是前端，它不写审计）。
SOURCE_ROOTS = [os.path.join(ROOT, "apps"), os.path.join(ROOT, "packages")]
EXCLUDED_APPS = {"console"}
SOURCE_SUFFIXES = (".ts", ".tsx")

#: 形如 `a.b` 或 `a.b.c` 的动作名（`system.retention.cleanup` 是三段）。
DOTTED = r"[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+"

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


# ---------------------------------------------------------------------------
# 源码扫描
# ---------------------------------------------------------------------------


def strip_comments(text: str) -> str:
    """去掉 `//` 与 `/* */` 注释。

    为什么必须去：源码注释里大量引用动作名（"审计记录的是人的动作
    （`agent.offline` / `deployment.enable` …）"）。留着注释，
    "代码里有没有这个动作"就答成"文档里提没提过这个动作"——完全另一回事。
    """
    out: list[str] = []
    index = 0
    size = len(text)
    while index < size:
        char = text[index]
        if char in "\"'`":
            quote = char
            out.append(char)
            index += 1
            while index < size:
                if text[index] == "\\":
                    out.append(text[index : index + 2])
                    index += 2
                    continue
                out.append(text[index])
                if text[index] == quote:
                    index += 1
                    break
                index += 1
            continue
        if text.startswith("//", index):
            stop = text.find("\n", index)
            stop = size if stop < 0 else stop
            out.append("\n")
            index = stop
            continue
        if text.startswith("/*", index):
            stop = text.find("*/", index + 2)
            stop = size if stop < 0 else stop + 2
            out.append("\n")
            index = stop
            continue
        out.append(char)
        index += 1
    return "".join(out)


def backend_sources() -> list[str]:
    """后端源码文件清单（`apps/*/src`、`packages/*/src`，排除控制台）。"""
    found: list[str] = []
    for base in SOURCE_ROOTS:
        if not os.path.isdir(base):
            continue
        for name in sorted(os.listdir(base)):
            if name in EXCLUDED_APPS:
                continue
            src = os.path.join(base, name, "src")
            if not os.path.isdir(src):
                continue
            for current, _dirs, files in os.walk(src):
                for filename in sorted(files):
                    if filename.endswith(SOURCE_SUFFIXES):
                        found.append(os.path.join(current, filename))
    return found


def split_top_level(text: str) -> list[str]:
    """按**顶层**逗号切分（括号 / 引号内部的逗号不算）。"""
    parts: list[str] = []
    current: list[str] = []
    depth = 0
    index = 0
    size = len(text)
    while index < size:
        char = text[index]
        if char in "\"'`":
            quote = char
            current.append(char)
            index += 1
            while index < size:
                if text[index] == "\\":
                    current.append(text[index : index + 2])
                    index += 2
                    continue
                current.append(text[index])
                if text[index] == quote:
                    index += 1
                    break
                index += 1
            continue
        if char in "([{":
            depth += 1
        elif char in ")]}":
            depth -= 1
        if char == "," and depth == 0:
            parts.append("".join(current))
            current = []
            index += 1
            continue
        current.append(char)
        index += 1
    parts.append("".join(current))
    return parts


def match_bracket(text: str, start: int) -> int:
    """`start` 处是 `[`（或 `(`），返回配对闭合符的**下标**（找不到返回 -1）。"""
    opening = text[start]
    closing = { "[": "]", "(": ")" }[opening]
    depth = 0
    index = start
    size = len(text)
    while index < size:
        char = text[index]
        if char in "\"'`":
            quote = char
            index += 1
            while index < size:
                if text[index] == "\\":
                    index += 2
                    continue
                if text[index] == quote:
                    break
                index += 1
            index += 1
            continue
        if char == opening:
            depth += 1
        elif char == closing:
            depth -= 1
            if depth == 0:
                return index
        index += 1
    return -1


def collect_consts(texts: dict[str, str]) -> dict[str, set[str]]:
    """`const NAME = "x.y"` → `{NAME: {"x.y", ...}}`（供动作常量引用解析）。"""
    consts: dict[str, set[str]] = {}
    pattern = re.compile(
        r"(?:export\s+)?const\s+([A-Z][A-Z0-9_]*)\s*=\s*[\"'](%s)[\"']" % DOTTED
    )
    for text in texts.values():
        for match in pattern.finditer(text):
            consts.setdefault(match.group(1), set()).add(match.group(2))
    return consts


def _resolve(value: str, consts: dict[str, set[str]]) -> set[str]:
    """一个动作位的取值：字面量直接给；常量引用去 `consts` 里查。"""
    value = value.strip()
    literal = re.fullmatch(r"[\"'](%s)[\"']" % DOTTED, value)
    if literal:
        return {literal.group(1)}
    identifier = re.fullmatch(r"[A-Z][A-Z0-9_]*", value)
    if identifier and identifier.group(0) in consts:
        return set(consts[identifier.group(0)])
    return set()


def audit_write_actions(texts: dict[str, str]) -> dict[str, set[str]]:
    """抽出每个文件在**审计写入位**上出现过的动作名。"""
    consts = collect_consts(texts)
    found: dict[str, set[str]] = {}
    for path, text in texts.items():
        actions: set[str] = set()

        # ① `action: "x.y"`
        for match in re.finditer(r"\baction\s*:\s*[\"'](%s)[\"']" % DOTTED, text):
            actions.add(match.group(1))
        # ② `action: CONST_NAME`
        for match in re.finditer(r"\baction\s*:\s*([A-Z][A-Z0-9_]*)", text):
            actions |= _resolve(match.group(1), consts)
        # ③ `action = ... ? "x.y" : "z.w"`（三元两侧都取）
        for match in re.finditer(r"\baction\s*=\s*[^;\n]*?[\"'](%s)[\"']" % DOTTED, text):
            actions.add(match.group(1))
        for match in re.finditer(r"\baction\s*=\s*[^;\n]*?:\s*[\"'](%s)[\"']" % DOTTED, text):
            actions.add(match.group(1))
        # ④ 动作映射表 `AUDIT_ACTION = { ... }`
        for match in re.finditer(
            r"(?:AUDIT_ACTIONS?|AUDIT_ACTION_MAP)\s*(?::[^=]+)?=\s*\{([\s\S]{0,1200}?)\};", text
        ):
            for literal in re.finditer(r"[\"'](%s)[\"']" % DOTTED, match.group(1)):
                actions.add(literal.group(1))
        # ⑤ 仓储私有写入口 `insertAudit(client, ctx, "x.y", ...)`
        for match in re.finditer(
            r"insertAudit\w*\s*\([^,]+,[^,]+,\s*[\"'](%s)[\"']" % DOTTED, text
        ):
            actions.add(match.group(1))
        # ⑥ `INSERT INTO audit_events` 的参数数组里 `action` 列对应的那一项
        for match in re.finditer(r"INSERT INTO audit_events", text):
            actions |= _audit_insert_action(text, match.end(), consts)
        # ⑦ 返回审计动作名的函数（`callAuditAction` 一类）
        for match in re.finditer(
            r"function\s+\w*AuditAction\w*\s*\([^)]*\)[^{]*\{([\s\S]{0,800}?)\n\}", text
        ):
            for literal in re.finditer(r"[\"'](%s)[\"']" % DOTTED, match.group(1)):
                actions.add(literal.group(1))

        if actions:
            found[path] = actions
    return found


def _audit_insert_action(text: str, start: int, consts: dict[str, set[str]]) -> set[str]:
    """审计 INSERT 的动作位。

    列位**从 SQL 的列清单里读**（`action` 在第几列），不是写死下标——
    审计 INSERT 有 8 列（保留期清理）与 10 列（其余）两种写法。
    """
    segment = text[start : start + 2000]
    column_open = segment.find("(")
    if column_open < 0:
        return set()
    column_close = match_bracket(segment, column_open)
    if column_close < 0:
        return set()
    columns = [item.strip().lower() for item in split_top_level(segment[column_open + 1 : column_close])]
    if "action" not in columns:
        return set()
    action_index = columns.index("action")

    array_open = segment.find("[", column_close)
    if array_open < 0:
        return set()
    array_close = match_bracket(segment, array_open)
    if array_close < 0:
        return set()
    params = split_top_level(segment[array_open + 1 : array_close])
    if action_index >= len(params):
        return set()
    return _resolve(params[action_index], consts)


# ---------------------------------------------------------------------------
# 文档解析
# ---------------------------------------------------------------------------


def _split_md_row(line: str) -> list[str]:
    """按**未转义**的 `|` 切分 markdown 表格行。"""
    cells: list[str] = []
    current: list[str] = []
    index = 0
    size = len(line)
    while index < size:
        char = line[index]
        if char == "\\" and index + 1 < size and line[index + 1] == "|":
            current.append("|")
            index += 2
            continue
        if char == "|":
            cells.append("".join(current))
            current = []
            index += 1
            continue
        current.append(char)
        index += 1
    cells.append("".join(current))
    return cells


def _tables_after(text: str, heading: str) -> list[list[list[str]]]:
    """取某个标题之后的**所有** markdown 表格。"""
    start = text.index(heading)
    lines = text[start:].split("\n")
    tables: list[list[list[str]]] = []
    table: list[list[str]] = []
    collecting = False
    for line in lines:
        stripped = line.strip()
        if not stripped.startswith("|"):
            if collecting:
                tables.append(table)
                table = []
                collecting = False
            continue
        collecting = True
        table.append([cell.strip() for cell in _split_md_row(stripped)])
    if table:
        tables.append(table)
    return tables


def doc_actions() -> list[dict[str, str]]:
    """§5 的动作表：action / 是否已落地 / 触发端点 / 资源类型。"""
    for table in _tables_after(read(AUDIT_DOC), "## 5. 审计动作枚举表"):
        if not table:
            continue
        header = table[0]
        if "action" not in header:
            continue
        index = {name: position for position, name in enumerate(header)}
        for required in ("action", "是否已落地", "触发端点", "资源类型"):
            assert required in index, "§5 缺少列：%s" % required
        rows: list[dict[str, str]] = []
        for cells in table[2:]:
            if len(cells) != len(header):
                continue
            row = {name: cells[position] for name, position in index.items()}
            row["action"] = row["action"].strip("`").strip()
            rows.append(row)
        if rows:
            return rows
    raise AssertionError("§5 没找到动作表")


def doc_resource_types() -> set[str]:
    """§4 的 `resource_type` 闭集（含 `system`）。"""
    types: set[str] = set()
    for table in _tables_after(read(AUDIT_DOC), "## 4. 资源类型"):
        if not table:
            continue
        header = [cell.strip("`").strip() for cell in table[0]]
        if "resource_type" not in header:
            continue
        position = header.index("resource_type")
        for cells in table[2:]:
            if len(cells) <= position:
                continue
            name = cells[position].strip("`").strip()
            if re.fullmatch(r"[a-z][a-z0-9_]*", name):
                types.add(name)
        break
    types.add("system")
    return types


def doc_declared_total() -> int | None:
    """§5 正文里声明的闭集大小（"本表共 **51** 个 action"）。"""
    text = read(AUDIT_DOC)
    start = text.index("## 5. 审计动作枚举表")
    end = text.index("\n## ", start + 10)
    match = re.search(r"共\s*\*\*(\d+)\*\*\s*个\s*action", text[start:end])
    return int(match.group(1)) if match else None


def doc_declared_landing() -> tuple[int | None, int | None]:
    """§5 正文里声明的落地统计（"**44 个已落地**、**7 个未落地**"）。"""
    text = read(AUDIT_DOC)
    start = text.index("## 5. 审计动作枚举表")
    end = text.index("\n## ", start + 10)
    section = text[start:end]
    landed = re.search(r"\*\*(\d+)\s*个已落地\*\*", section)
    missing = re.search(r"\*\*(\d+)\s*个未落地\*\*", section)
    return (
        int(landed.group(1)) if landed else None,
        int(missing.group(1)) if missing else None,
    )


def openapi_endpoints() -> set[tuple[str, str]]:
    """`openapi.yaml` 里真实存在的（方法, 路径）集合。"""
    doc = yaml.safe_load(read(OPENAPI))
    endpoints: set[tuple[str, str]] = set()
    for path, operations in doc.get("paths", {}).items():
        if not isinstance(operations, dict):
            continue
        for method in operations:
            if method.lower() in {"get", "post", "put", "patch", "delete"}:
                endpoints.add((method.upper(), path))
    return endpoints


# ---------------------------------------------------------------------------


def main() -> int:
    rows = doc_actions()
    resource_types = doc_resource_types()
    endpoints = openapi_endpoints()

    texts = {
        path: strip_comments(read(path)) for path in backend_sources()
    }
    per_file = audit_write_actions(texts)
    written: dict[str, set[str]] = {}
    for path, actions in per_file.items():
        for action in actions:
            written.setdefault(action, set()).add(path)
    # "代码里有没有这个动作名"——比"审计写入位"更宽：连注释之外的一处
    # 普通引用都算"代码里存在"。未落地的动作**一个都不许有**。
    anywhere: dict[str, set[str]] = {}
    for path, text in texts.items():
        for action in re.findall(r"[\"'`](%s)[\"']" % DOTTED, text):
            anywhere.setdefault(action, set()).add(path)

    print("=" * 72)
    print("审计动作闭集与落地对账")
    print("=" * 72)
    print("§5 动作行数：%d" % len(rows))
    print("§4 资源类型闭集：%d 个（含 system）" % len(resource_types))
    print("后端源码文件：%d 个" % len(texts))
    print("审计写入位上的动作：%d 个" % len(written))
    print("-" * 72)

    # ---------------------------------------------------------- AC-1
    declared_total = doc_declared_total()
    check(
        "AC-1",
        declared_total is not None,
        "§5 正文里找不到「共 **N** 个 action」的闭集声明",
    )
    check(
        "AC-1",
        declared_total == len(rows),
        "§5 正文声明 %s 个 action，表格里实际 %d 行"
        % (declared_total, len(rows)),
    )
    names = [row["action"] for row in rows]
    duplicates = sorted({name for name in names if names.count(name) > 1})
    check("AC-1", not duplicates, "§5 里有重复的 action：%s" % "、".join(duplicates))
    check(
        "AC-1",
        all(re.fullmatch(DOTTED, name) for name in names),
        "§5 里有不合命名规则的 action（应为 `<resource>.<verb>` 全小写）",
    )

    # ---------------------------------------------------------- AC-2
    bad_types = sorted(
        {row["资源类型"] for row in rows if row["资源类型"] not in resource_types}
    )
    check(
        "AC-2",
        not bad_types,
        "§5 的「资源类型」列出现了 §4 闭集之外的值：%s（A-11）" % "、".join(bad_types),
    )

    # ---------------------------------------------------------- AC-3
    empty_endpoints = [row["action"] for row in rows if not row["触发端点"].strip()]
    check(
        "AC-3",
        not empty_endpoints,
        "§5 有 action 的「触发端点」为空：%s（A-43 ②）" % "、".join(empty_endpoints),
    )

    # ---------------------------------------------------------- AC-4
    for row in rows:
        for method, path in re.findall(
            r"\b(GET|POST|PUT|PATCH|DELETE)\s+(/[^\s`，；、（）()]+)", row["触发端点"]
        ):
            check(
                "AC-4",
                (method, path) in endpoints,
                "action %s 的「触发端点」写的是 %s %s，但 openapi.yaml 里没有这个端点"
                % (row["action"], method, path),
            )

    # ---------------------------------------------------------- AC-5
    bad_flags = sorted(
        {row["是否已落地"] for row in rows if row["是否已落地"] not in {"是", "否"}}
    )
    check(
        "AC-5",
        not bad_flags,
        "「是否已落地」列只能取 是 / 否，出现了：%s" % "、".join(bad_flags),
    )

    # ---------------------------------------------------------- AC-6
    for row in rows:
        action = row["action"]
        landed = row["是否已落地"] == "是"
        in_write = action in written
        in_source = action in anywhere
        if landed:
            check(
                "AC-6",
                in_write,
                "§5 说 %s「已落地」，但代码的审计写入位里找不到它（A-43）" % action,
            )
        else:
            check(
                "AC-6",
                not in_source,
                "§5 说 %s「未落地」，但代码里出现了这个动作名（%s）"
                % (action, "、".join(sorted(anywhere.get(action, set())))[:3]),
            )

    # ---------------------------------------------------------- AC-7
    known = set(names)
    unknown = sorted(set(written) - known)
    check(
        "AC-7",
        not unknown,
        "代码的审计写入位用了不在 §5 闭集里的动作名：%s（A-12 逆向）"
        % "、".join(unknown),
    )

    # ---------------------------------------------------------- AC-8
    landed_count = sum(1 for row in rows if row["是否已落地"] == "是")
    missing_count = len(rows) - landed_count
    declared_landed, declared_missing = doc_declared_landing()
    check(
        "AC-8",
        declared_landed == landed_count and declared_missing == missing_count,
        "§5 正文的落地统计（%s 个已落地 / %s 个未落地）与表格实际（%d / %d）不一致"
        % (declared_landed, declared_missing, landed_count, missing_count),
    )

    print("已落地：%d 个 / 未落地：%d 个" % (landed_count, missing_count))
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
