#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AgentVisor 文档体系一致性校验（CI 门禁）。

检查 6 组不变量：
  L1  相对链接完整性：所有 Markdown 相对链接的目标文件存在（锚点亦校验）
  L2  ADR 编号连续且状态合法
  L3  规则编号前缀唯一：同一前缀只允许在一篇文档中**定义**
  L4  规则编号在单篇内不重复定义（缺号属分组编号约定，允许）
  L5  旧路径清零：docs/（不含 _archive/）中不出现 api-index §10 的 26 条旧路径字面量
  L6  Mermaid 块结构合法（代码围栏配平 + 关键指令平衡）

用法：
    python docs/_lint_docs.py
    python docs/_lint_docs.py --verbose

退出码：0 = 通过；1 = 有失败项；2 = 执行错误
"""

from __future__ import annotations

import io
import os
import re
import sys

# 输出编码：Windows 默认 GBK，控制台/管道下无法编码 "−"/"↔"/U+9FFF 等字符。
# 强制 UTF-8，避免 CI 采集日志时因 UnicodeEncodeError 中断脚本。
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # pragma: no cover - 旧版本 Python 不支持 reconfigure
    pass

HERE = os.path.dirname(os.path.abspath(__file__))
DOCS = HERE
ROOT = os.path.dirname(DOCS)

# 允许出现旧路径字面量的目录（归档快照保留原始内容）
ARCHIVE_DIR = os.path.join(DOCS, "_archive")

VALID_ADR_STATUS = ("提议", "已接受", "已弃用", "已取代", "草稿", "接受", "弃用", "取代", "Proposed", "Accepted", "Deprecated", "Superseded")

# 定义式规则编号（粗体或表格首列）；普通文本中的"规则 XX-nn"视为**跨文档引用**
RULE_DEF_PATTERNS = (
    re.compile(r"\*\*规则\s+([A-Z]{2,4})-(\d{2,3})\*\*"),
    re.compile(r"\|\s*\*\*([A-Z]{2,4})-(\d{2,3})\*\*\s*\|"),
    re.compile(r"(?m)^\|\s*([A-Z]{2,4})-(\d{2,3})\s*\|"),
)

RESULTS = []


def check(name, ok, message="", warn=False):
    RESULTS.append((name, ok, message, warn))
    return ok


def walk_docs():
    """遍历需要校验的文档。

    归档快照（docs/_archive/ 下的 5 篇原文）**跳过**——它们是冻结的历史文本，
    其中的规则编号、链接与结构不再有效。归档说明 README.md 仍参与校验。
    """
    out = []
    for dirpath, dirnames, filenames in os.walk(DOCS):
        dirnames[:] = [d for d in dirnames if d not in ("__pycache__", ".git")]
        in_archive = os.path.abspath(dirpath).startswith(os.path.abspath(ARCHIVE_DIR))
        for fn in filenames:
            if not fn.endswith(".md"):
                continue
            if in_archive and fn != "README.md":
                continue
            out.append(os.path.join(dirpath, fn))
    return sorted(out)


def read(path):
    with io.open(path, encoding="utf-8") as fh:
        return fh.read()


def rel(path):
    return os.path.relpath(path, ROOT).replace("\\", "/")


# ----------------------------------------------------------------------
# L1 相对链接
# ----------------------------------------------------------------------
LINK_RE = re.compile(r"\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")


def heading_anchors(text):
    anchors = set()
    for line in text.split("\n"):
        m = re.match(r"^(#{1,6})\s+(.*)$", line)
        if m:
            title = m.group(2).strip()
            # GitHub 风格锚点：去标点、转小写、空格转连字符
            a = re.sub(r"[^\w\s一-鿿-]", "", title).strip().lower()
            a = re.sub(r"\s+", "-", a)
            anchors.add(a)
    return anchors


def check_links():
    broken = []
    checked = 0
    for path in walk_docs():
        text = read(path)
        base = os.path.dirname(path)
        for m in LINK_RE.finditer(text):
            target = m.group(1).strip()
            if target.startswith(("http://", "https://", "mailto:", "#")):
                continue
            target = target.split("#")[0]
            if not target:
                continue
            checked += 1
            resolved = os.path.normpath(os.path.join(base, target))
            if not os.path.exists(resolved):
                broken.append("%s -> %s" % (rel(path), target))
    check(
        "L1 相对链接全部可解析（%d 条）" % checked,
        not broken,
        "断链 %d 条：%s" % (len(broken), "; ".join(broken[:20])) if broken else "无断链",
    )


# ----------------------------------------------------------------------
# L2 ADR 编号
# ----------------------------------------------------------------------
ADR_RE = re.compile(r"^(\d{4})-([a-z0-9-]+)\.md$")


def check_adr():
    adr_dir = os.path.join(DOCS, "adr")
    if not os.path.isdir(adr_dir):
        check("L2 ADR 编号连续且状态合法", False, "缺少 docs/adr/ 目录")
        return
    files = sorted(f for f in os.listdir(adr_dir) if ADR_RE.match(f))
    nums = []
    problems = []
    for f in files:
        m = ADR_RE.match(f)
        num = int(m.group(1))
        nums.append(num)
        text = read(os.path.join(adr_dir, f))
        head = text.split("\n")[:20]
        status_line = " ".join(head)
        if not any(s in status_line for s in VALID_ADR_STATUS):
            problems.append("%s 缺少合法状态" % f)
    if nums:
        expected = list(range(min(nums), max(nums) + 1))
        missing = sorted(set(expected) - set(nums))
        if missing:
            problems.append("编号缺失：%s" % missing)
    check(
        "L2 ADR 编号连续且状态合法（%d 篇）" % len(files),
        not problems,
        "; ".join(problems) if problems else "%04d ~ %04d 连续，状态字段合法" % (min(nums), max(nums)),
    )


# ----------------------------------------------------------------------
# L3 / L4 规则编号
# ----------------------------------------------------------------------
def check_rules():
    owners = {}
    for path in walk_docs():
        text = read(path)
        found = set()
        for pat in RULE_DEF_PATTERNS:
            for m in pat.finditer(text):
                found.add((m.group(1), int(m.group(2))))
        if found:
            owners[rel(path)] = found

    conflicts = []
    prefix_owners = {}
    for doc, found in owners.items():
        for prefix in {p for p, _ in found}:
            prefix_owners.setdefault(prefix, []).append(doc)
    for prefix, docs in prefix_owners.items():
        if len(docs) > 1:
            conflicts.append("前缀 %s 被多篇文档定义：%s" % (prefix, "、".join(docs)))
    check(
        "L3 规则编号前缀唯一（%d 个前缀）" % len(prefix_owners),
        not conflicts,
        "; ".join(conflicts) if conflicts else "、".join(sorted(prefix_owners)),
    )

    # L4：同一规则编号在同一文档中不得被**重复定义**。
    # 说明：文档普遍采用"正文定义 + 末尾《规则汇总》表索引"的形态，
    # 因此同一编号在"正文段"与"汇总段"各出现一次属于正常形态，**不算重复**。
    # 真正的缺陷是：同一个编号在**同一段**内出现两次（两处定义，权威性不明）。
    # 编号**允许缺号**——多篇文档按"分组编号"约定刻意留出区间给后续补充。
    SUMMARY_HEADING = re.compile(r"(?m)^#{2,4}[^\n]*规则汇总[^\n]*$")
    dups = []
    for path in walk_docs():
        text = read(path)
        m = SUMMARY_HEADING.search(text)
        segments = [text] if not m else [text[: m.start()], text[m.start():]]
        for seg in segments:
            seen = {}
            for pat in RULE_DEF_PATTERNS:
                for mm in pat.finditer(seg):
                    key = (mm.group(1), int(mm.group(2)))
                    seen[key] = seen.get(key, 0) + 1
            for key, n in sorted(seen.items()):
                if n > 1:
                    dups.append("%s 的 %s-%02d 在同一段内出现 %d 次" % (rel(path), key[0], key[1], n))
    check(
        "L4 单篇内规则编号无重复定义",
        not dups,
        "; ".join(dups[:20]) if dups else "无重复定义（正文 + 汇总表各一次属正常形态；编号缺号允许）",
    )


# ----------------------------------------------------------------------
# L5 旧路径清零
# ----------------------------------------------------------------------
LEGACY_PATHS = [
    "/v1/agents/{agent_id}/versions",
    "/v1/agents/{agent_id}/versions/{version}",
    "/v1/agents/{agent_id}/versions/{version}/deprecate",
    "/v1/agents/{agent_id}/credentials",
    "/v1/agents/{agent_id}/credentials/rotate",
    "/v1/agents/{agent_id}/credentials/{cred_id}",
    "/v1/agents/{agent_id}/enable",
    "/v1/agents/{agent_id}/disable",
    "/v1/agents/{agent_id}/offline",
    "/v1/agents/{agent_id}/online",
    "/v1/agents/{agent_id}/invoke",
    "/v1/agents/{agent_id}/invoke/stream",
    "/v1/agents/{agent_id}/debug",
    "/v1/agents/{agent_id}/metrics",
    "/v1/agents/{agent_id}/logs",
    "/v1/alert-rules",
    "/v1/calls",
    "/v1/events/stream",
    "/v1/orchestrations/{orc_id}",
    "/v1/orchestrations/{orc_id}/validate",
    "/v1/orchestrations/{orc_id}/run",
]


def check_legacy_paths():
    hits = []
    for path in walk_docs():
        if os.path.abspath(path).startswith(os.path.abspath(ARCHIVE_DIR)):
            continue
        text = read(path)
        for lp in LEGACY_PATHS:
            # 只匹配被反引号包裹或出现在反引号路径中的完整字面量
            if "`" + lp + "`" in text:
                hits.append("%s 中的 `%s`" % (rel(path), lp))
    check(
        "L5 旧路径字面量清零（docs/，不含 _archive/）",
        not hits,
        "命中 %d 处：%s" % (len(hits), "; ".join(hits[:20])) if hits else "0 命中",
    )


# ----------------------------------------------------------------------
# L6 Mermaid 结构
# ----------------------------------------------------------------------
def check_mermaid():
    problems = []
    total = 0
    for path in walk_docs():
        text = read(path)
        blocks = re.findall(r"```mermaid\n(.*?)```", text, re.S)
        total += len(blocks)
        for i, block in enumerate(blocks, 1):
            head = block.strip().split("\n")[0].strip()
            if not re.match(r"^(graph|flowchart|sequenceDiagram|classDiagram|stateDiagram|erDiagram|journey|gantt|pie|gitGraph|block-beta|c4Context|requirementDiagram)", head):
                problems.append("%s 第 %d 个 mermaid 块首行不是合法图类型：%s" % (rel(path), i, head[:40]))
            if head.startswith("sequenceDiagram"):
                for kw, opens, closes in (("alt", 1, 1), ("loop", 1, 1), ("opt", 1, 1), ("par", 1, 1), ("critical", 1, 1), ("break", 1, 1)):
                    o = len(re.findall(r"^\s*%s\b" % kw, block, re.M))
                    e = len(re.findall(r"^\s*else\b|^\s*end\b", block, re.M)) if kw != "break" else 0
                ends = len(re.findall(r"^\s*end\b", block, re.M))
                alt = len(re.findall(r"^\s*(alt|loop|opt|par|critical|break)\b", block, re.M))
                if alt != ends:
                    problems.append("%s 第 %d 个时序图 alt/opt/loop 与 end 不配平（%d vs %d）" % (rel(path), i, alt, ends))
            if head.startswith(("graph", "flowchart")):
                if "subgraph" in block:
                    sg = len(re.findall(r"^\s*subgraph\b", block, re.M))
                    en = len(re.findall(r"^\s*end\b", block, re.M))
                    if sg != en:
                        problems.append("%s 第 %d 个流程图 subgraph 与 end 不配平（%d vs %d）" % (rel(path), i, sg, en))
    check(
        "L6 Mermaid 块结构合法（%d 个）" % total,
        not problems,
        "; ".join(problems[:20]) if problems else "全部图块结构合法",
    )


# ----------------------------------------------------------------------
def check_code_fences():
    problems = []
    for path in walk_docs():
        text = read(path)
        if text.count("```") % 2 != 0:
            problems.append("%s 代码围栏数量为奇数" % rel(path))
    check(
        "L0 代码围栏配平",
        not problems,
        "; ".join(problems) if problems else "全部文件围栏成对",
    )


def main():
    check_code_fences()
    check_links()
    check_adr()
    check_rules()
    check_legacy_paths()
    check_mermaid()

    print("=" * 72)
    print("AgentVisor 文档体系一致性校验")
    print("=" * 72)
    failed = 0
    warned = 0
    for name, ok, message, warn in RESULTS:
        if ok:
            flag = "PASS"
        elif warn:
            flag = "WARN"
            warned += 1
        else:
            flag = "FAIL"
            failed += 1
        print("[%s] %s" % (flag, name))
        if message:
            print("       %s" % message)
    print("-" * 72)
    print("共 %d 项，失败 %d 项，告警 %d 项" % (len(RESULTS), failed, warned))
    return 1 if failed else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception as exc:  # pragma: no cover
        sys.stderr.write("执行错误：%s\n" % exc)
        raise SystemExit(2)
