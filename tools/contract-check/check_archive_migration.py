#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
归档迁移完整性校验（CI 门禁 · 对应 B4 验收项 ① / M0-13）。

检查三件事：
  1) **快照完整性**：docs/_archive/ 下 5 篇快照的 **MD5 与行数**必须与
     docs/_archive/README.md《归档清单》中登记的基线值**逐项一致**
     （基线值在归档当日由原始 doc/ 下的文件算出，此后成为防篡改凭据）
  2) **迁移覆盖**：docs/_archive/README.md 的《迁移映射表》覆盖了 5 篇原文的**全部一级章节**
     （一级章节 = 原文中最深一级的编号标题；缺失即为迁移遗漏）
  3) **与原始目录对照**（仅当仓库根仍存在 doc/ 时执行）：归档与 doc/ 下同名文件 MD5 一致；
     doc/ 已按 OI-04 裁决删除后本项自动跳过——此时第 1) 项承担完整性保证

用法：
    python tools/contract-check/check_archive_migration.py
    python tools/contract-check/check_archive_migration.py --verbose

退出码：0 = 通过；1 = 有问题；2 = 执行错误
"""

from __future__ import annotations

import hashlib
import io
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
# Windows 控制台默认 GBK——脚本里要打中文 / 符号，
# 不显式切 UTF-8 就会在打印时抛 UnicodeEncodeError。
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # pragma: no cover
    pass

ROOT = os.path.dirname(os.path.dirname(HERE))
ARCHIVE_DIR = os.path.join(ROOT, "docs", "_archive")
LEGACY_DIR = os.path.join(ROOT, "doc")
MAPPING = os.path.join(ARCHIVE_DIR, "README.md")

ORIGINALS = ["basic.md", "info.md", "keshihua.md", "luodijianyi.md", "zhinengti.md"]

# 标题：`#` ~ `######`，捕获深度与标题文本
HEAD_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$")

# 章节编号：`12 标题` / `12. 标题` / `阶段 3：标题`
NUM_RE = re.compile(r"^(\d+)(?:\.(\d+))?[\s\.、：:]")
STAGE_RE = re.compile(r"^阶段\s*\d")

# 《归档清单》表格行：| [`basic.md`](./basic.md) | 439 | 定位 | `36cc...` |
LEDGER_RE = re.compile(
    r"^\|\s*\[`(?P<name>[^`]+)`\]\(\./(?P<path>[^)]+)\)\s*\|\s*(?P<lines>\d+)\s*\|"
    r"[^|]*\|\s*`(?P<md5>[0-9a-fA-F]{32})`\s*\|"
)


def read(path):
    with io.open(path, encoding="utf-8") as fh:
        return fh.read()


def md5(path):
    h = hashlib.md5()
    with io.open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def line_count(path):
    """与 `wc -l` 语义一致：统计换行符个数。"""
    with io.open(path, "rb") as fh:
        return fh.read().count(b"\n")


def parse_ledger(text):
    """解析《归档清单》表 → [(name, lines, md5), ...]"""
    out = []
    for line in text.split("\n"):
        m = LEDGER_RE.match(line.strip())
        if m:
            out.append((m.group("name"), int(m.group("lines")), m.group("md5").lower()))
    return out


def top_sections(path):
    """返回该原文的**一级章节**标题列表。

    判定方式：先找到**第一个编号章节标题**（`N.` / `N ` / `阶段 N`）所处的标题深度，
    该深度即为本文档的"章节深度"；随后**同深度**的所有标题都算一级章节
    （含"横向""三个不要做""一句话总结"这类无编号的并列章节），
    更深的标题属于小节，不计入。
    """
    text = read(path)
    all_heads = []  # (depth, title)
    in_fence = False
    for line in text.split("\n"):
        if line.strip().startswith("```"):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        m = HEAD_RE.match(line)
        if m:
            all_heads.append((len(m.group(1)), m.group(2).strip()))
    if not all_heads:
        return []

    # 章节深度 = 第一个编号章节标题的深度
    depth = None
    for d, title in all_heads:
        if NUM_RE.match(title) or STAGE_RE.match(title):
            depth = d
            break
    if depth is None:
        depth = min(d for d, _ in all_heads)

    # 同深度的标题即为一级章节；首个文档大标题（如 `# AgentVisor ...`）若与章节同深度则排除
    heads = [t for d, t in all_heads if d == depth]
    return heads


def norm(s):
    """归一化标题，用于映射表匹配：去掉编号前缀、引号、空白与 Markdown 强调符号。"""
    s = s.strip()
    s = re.sub(r"^[#\s]*(?:\d+(?:\.\d+)*)?[.、]?\s*", "", s)
    s = s.replace("**", "").replace("`", "")
    s = re.sub(r"[（(].*?[)）]", "", s)
    s = s.replace("★", "").replace('"', "").replace("“", "").replace("”", "")
    s = re.sub(r"\s+", "", s)
    return s


def main():
    problems = []
    verbose = "--verbose" in sys.argv

    if not os.path.isdir(ARCHIVE_DIR):
        sys.stderr.write("缺少归档目录：%s\n" % ARCHIVE_DIR)
        return 2
    if not os.path.isfile(MAPPING):
        sys.stderr.write("缺少迁移映射表：%s\n" % MAPPING)
        return 2

    mapping_text = read(MAPPING)
    ledger = parse_ledger(mapping_text)
    ledger_by_name = {name: (lines, digest) for name, lines, digest in ledger}

    missing_in_ledger = [fn for fn in ORIGINALS if fn not in ledger_by_name]
    if missing_in_ledger:
        problems.append(
            "《归档清单》未登记以下快照的 MD5 基线：%s" % "、".join(missing_in_ledger)
        )

    # ---------------------------------------------------------------- 1) 快照完整性
    print("=" * 72)
    print("归档迁移完整性校验")
    print("=" * 72)
    print("[1/3] 归档快照与登记基线（MD5 + 行数）一致")
    for fn in ORIGINALS:
        arch = os.path.join(ARCHIVE_DIR, fn)
        if not os.path.isfile(arch):
            problems.append("归档缺少 %s" % fn)
            continue
        cur_md5 = md5(arch)
        cur_lines = line_count(arch)
        if fn not in ledger_by_name:
            print("      %-16s 未登记基线（跳过校验）" % fn)
            continue
        exp_lines, exp_md5 = ledger_by_name[fn]
        if cur_md5 != exp_md5:
            problems.append(
                "%s 的 MD5 与登记基线不一致：实际 %s vs 登记 %s" % (fn, cur_md5, exp_md5)
            )
        elif cur_lines != exp_lines:
            problems.append(
                "%s 的行数与登记基线不一致：实际 %d vs 登记 %d" % (fn, cur_lines, exp_lines)
            )
        else:
            print("      %-16s MD5 %s  行数 %d  一致" % (fn, cur_md5, cur_lines))

    # ---------------------------------------------------------------- 2) 与原始目录对照
    legacy_present = os.path.isdir(LEGACY_DIR)
    print("[2/3] 与仓库根 doc/ 原文目录对照")
    if legacy_present:
        for fn in ORIGINALS:
            arch = os.path.join(ARCHIVE_DIR, fn)
            legacy = os.path.join(LEGACY_DIR, fn)
            if not os.path.isfile(arch) or not os.path.isfile(legacy):
                print("      %-16s 原文缺失（仅校验归档存在）" % fn)
                continue
            a, l = md5(arch), md5(legacy)
            if a != l:
                problems.append("%s 的 MD5 不一致：归档 %s vs 原文 %s" % (fn, a, l))
            else:
                print("      %-16s MD5 %s  一致" % (fn, a))
    else:
        print("      仓库根 doc/ 已按 OI-04 裁决删除 —— 本项跳过，")
        print("      完整性由 [1/3] 的登记基线（MD5 + 行数）保证")

    # ---------------------------------------------------------------- 3) 迁移覆盖
    print("[3/3] 迁移映射表覆盖旧文一级章节")
    mapping_norm = norm(mapping_text)
    total = 0
    missing_total = 0
    for fn in ORIGINALS:
        arch = os.path.join(ARCHIVE_DIR, fn)
        if not os.path.isfile(arch):
            continue
        heads = top_sections(arch)
        missing = []
        for h in heads:
            total += 1
            key = norm(h)
            # 标题在映射表中出现即视为已覆盖（允许编号差异与措辞微调）
            if key and key in mapping_norm:
                continue
            missing.append(h)
        missing_total += len(missing)
        status = "覆盖 %d/%d" % (len(heads) - len(missing), len(heads))
        if missing:
            problems.append("%s 的一级章节未出现在迁移映射表中：%s" % (fn, "、".join(missing)))
            print("      %-16s %s  缺：%s" % (fn, status, "、".join(missing)))
        else:
            print("      %-16s %s  全覆盖" % (fn, status))
        if verbose:
            for h in heads:
                print("           - %s" % h)

    print("-" * 72)
    print("一级章节总数：%d，未覆盖：%d" % (total, missing_total))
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
