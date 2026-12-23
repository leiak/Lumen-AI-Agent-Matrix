#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
未决问题台账完整性校验（CI 门禁 · 对应 OQ-01 / OQ-02 / OQ-04 / OQ-06 / OQ-10）。

检查 docs/open-issues.md 的四件事：
  1) **条目字段齐全**：每条 OI-xx 必须有 编号 / 问题 / 影响面 / ≥2 个候选 /
     阻塞对象 / 负责人 / 截止 / 保守默认 / 解除条件 / 当前状态（规则 OQ-01）
  2) **状态合法且一致**：状态只能是「未裁决」或「已裁决」；§1 总览表的状态
     必须与正文条目一致（规则 OQ-09）
  3) **已裁决条目有落点**：「已裁决」必须同时给出「裁决」与「落地位置」两行，
     且落地位置里的相对链接可解析（规则 OQ-07 / OQ-10）
  4) **无悬空引用**：文中出现的每个 OI-xx 编号都必须在台账中有对应条目

用法：
    python tools/contract-check/check_open_issues.py
    python tools/contract-check/check_open_issues.py --verbose

退出码：0 = 通过；1 = 有问题；2 = 执行错误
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

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
LEDGER = os.path.join(ROOT, "docs", "open-issues.md")

# 条目必备字段（表格行的首列）
REQUIRED_FIELDS = [
    "编号",
    "问题",
    "影响面",
    "候选 A",
    "候选 B",
    "阻塞对象",
    "负责人",
    "截止",
    "保守默认",
    "解除条件",
    "当前状态",
]

VALID_STATUS = ("未裁决", "已裁决")

# 「## N. OI-xx —— 标题」形式的条目标题
ENTRY_RE = re.compile(r"^##\s+\d+\.\s+(OI-\d{2})\s+——\s+(.+?)\s*$")

# 表格行：| **字段** | 内容 |
ROW_RE = re.compile(r"^\|\s*\*\*(?P<key>[^*]+)\*\*\s*\|(?P<val>.*)\|\s*$")

# 总览表行：| **OI-xx** | 问题 | 阻塞对象 | 负责人 | 截止 | 状态 | 保守默认 |
OVERVIEW_RE = re.compile(r"^\|\s*\*\*(?P<id>OI-\d{2})\*\*\s*\|")
OVERVIEW_STATUS_COL = 5  # 状态列在总览表中的位置（0 起）

LINK_RE = re.compile(r"\]\((?P<path>[^)#]+)(?:#[^)]*)?\)")


def read(path):
    with io.open(path, encoding="utf-8") as fh:
        return fh.read()


def match_field(fields, field):
    """在条目的字段表里找到与 `field` 对应的键。

    台账中部分字段带规则编号后缀（如「保守默认（OQ-06）」），按前缀匹配。
    """
    if field in fields:
        return field
    for key in fields:
        if key.startswith(field + "（") or key.startswith(field + " ("):
            return key
    return None


def split_row(line):
    """把 `| a | b | c |` 拆成单元格列表（去掉首尾空单元）。"""
    cells = line.strip().strip("|").split("|")
    return [c.strip() for c in cells]


def main():
    verbose = "--verbose" in sys.argv
    if not os.path.isfile(LEDGER):
        sys.stderr.write("缺少未决问题台账：%s\n" % LEDGER)
        return 2

    text = read(LEDGER)
    lines = text.split("\n")
    problems = []
    checks = 0

    # ---------------------------------------------------------------- 1) 切分条目
    entries = []  # (oid, title, start_line, fields{})
    current = None
    for lineno, line in enumerate(lines, 1):
        m = ENTRY_RE.match(line)
        if m:
            current = {"oid": m.group(1), "title": m.group(2), "start": lineno, "fields": {}}
            entries.append(current)
            continue
        if current is None:
            continue
        rm = ROW_RE.match(line.strip())
        if rm:
            current["fields"][rm.group("key").strip()] = rm.group("val").strip()

    if not entries:
        problems.append("未解析出任何 OI-xx 条目（标题格式应为 `## N. OI-xx —— 标题`）")

    # ---------------------------------------------------------------- 2) 字段齐全
    for e in entries:
        for field in REQUIRED_FIELDS:
            checks += 1
            key = match_field(e["fields"], field)
            if key is None:
                problems.append("%s 缺少必填字段「%s」" % (e["oid"], field))
                continue
            if not e["fields"][key].strip():
                problems.append("%s 的「%s」为空" % (e["oid"], key))
        # 候选方案 ≥ 2
        checks += 1
        cand = [k for k in e["fields"] if k.startswith("候选")]
        if len(cand) < 2:
            problems.append("%s 的候选方案只有 %d 个（规则 OQ-01 要求 ≥ 2）" % (e["oid"], len(cand)))

    # ---------------------------------------------------------------- 3) 状态合法 + 已裁决有落点
    for e in entries:
        checks += 1
        status = e["fields"].get(match_field(e["fields"], "当前状态") or "", "")
        if not any(s in status for s in VALID_STATUS):
            problems.append("%s 的当前状态非法：%s（只允许 %s）" % (e["oid"], status, " / ".join(VALID_STATUS)))
            continue
        if "已裁决" in status:
            for field in ("裁决", "落地位置"):
                checks += 1
                if match_field(e["fields"], field) is None:
                    problems.append("%s 已裁决但缺少「%s」行（规则 OQ-07 / OQ-10）" % (e["oid"], field))
            # 落地位置里的相对链接必须可解析
            for field in ("裁决", "落地位置"):
                key = match_field(e["fields"], field)
                val = e["fields"].get(key, "") if key else ""
                for lm in LINK_RE.finditer(val):
                    target = lm.group("path")
                    if target.startswith(("http://", "https://", "mailto:")):
                        continue
                    resolved = os.path.normpath(
                        os.path.join(os.path.dirname(LEDGER), target)
                    )
                    if not os.path.exists(resolved):
                        problems.append(
                            "%s 的「%s」链接不可解析：%s" % (e["oid"], field, target)
                        )

    # ---------------------------------------------------------------- 4) 总览表一致
    overview = {}
    for line in lines:
        m = OVERVIEW_RE.match(line.strip())
        if m:
            cells = split_row(line)
            status = cells[OVERVIEW_STATUS_COL] if len(cells) > OVERVIEW_STATUS_COL else ""
            status = status.replace("*", "").replace("`", "").strip()
            overview[m.group("id")] = status
    for e in entries:
        checks += 1
        if e["oid"] not in overview:
            problems.append("%s 未登记在 §1 台账总览表中" % e["oid"])
            continue
        body = e["fields"].get(match_field(e["fields"], "当前状态") or "", "")
        body_status = "已裁决" if "已裁决" in body else "未裁决"
        if overview[e["oid"]] != body_status:
            problems.append(
                "%s 的状态不一致：总览表为「%s」，正文为「%s」"
                % (e["oid"], overview[e["oid"]], body_status)
            )
    checks += 1
    for oid in overview:
        if oid not in {e["oid"] for e in entries}:
            problems.append("总览表登记了 %s，但正文没有对应条目" % oid)

    # ---------------------------------------------------------------- 5) 无悬空 OI 引用
    declared = {e["oid"] for e in entries}
    for lineno, line in enumerate(lines, 1):
        for ref in re.findall(r"\bOI-\d{2}\b", line):
            checks += 1
            if ref not in declared:
                problems.append("第 %d 行引用了未登记的 %s" % (lineno, ref))

    # ---------------------------------------------------------------- 输出
    print("=" * 72)
    print("未决问题台账完整性校验")
    print("=" * 72)
    for e in entries:
        _k = match_field(e["fields"], "当前状态")
        status = "已裁决" if "已裁决" in e["fields"].get(_k or "", "") else "未裁决"
        print("      %-8s %-6s %s" % (e["oid"], status, e["title"]))
    print("-" * 72)
    print("条目数：%d（已裁决 %d / 未裁决 %d）"
          % (len(entries),
             sum(1 for e in entries
                 if "已裁决" in e["fields"].get(match_field(e["fields"], "当前状态") or "", "")),
             sum(1 for e in entries
                 if "未裁决" in e["fields"].get(match_field(e["fields"], "当前状态") or "", ""))))
    print("校验项 %d 个，失败 %d 项" % (checks, len(problems)))
    if problems:
        for p in problems[:40]:
            print("  PROBLEM  %s" % p)
        print("-" * 72)
        print("结论：FAIL")
        return 1
    print("-" * 72)
    print("结论：PASS")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception as exc:  # pragma: no cover
        sys.stderr.write("执行错误：%s\n" % exc)
        raise SystemExit(2)
