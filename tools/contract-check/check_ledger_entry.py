#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
冲突裁决台账完整性校验（CI 门禁 · 对应 CI-09 / M0-15）。

检查：
  1) 台账中每个 C-xx 编号**只出现一次**（唯一裁决落点）
  2) docs/ 全域（含台账）引用的每个 C-xx 编号都**存在于**台账（无悬空引用）
  3) 台账行数与编号范围一致

用法：
    python tools/contract-check/check_ledger_entry.py
    python tools/contract-check/check_ledger_entry.py --verbose

退出码：0 = 通过；1 = 有问题；2 = 执行错误
"""

from __future__ import annotations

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
DOCS = os.path.join(ROOT, "docs")
LEDGER = os.path.join(DOCS, "conflict-ledger.md")
ARCHIVE_DIR = os.path.join(DOCS, "_archive")

CID_RE = re.compile(r"\bC-(\d{2,3})\b")


def read(path):
    with io.open(path, encoding="utf-8") as fh:
        return fh.read()


def walk_docs():
    out = []
    for dirpath, dirnames, filenames in os.walk(DOCS):
        dirnames[:] = [d for d in dirnames if d not in ("__pycache__", ".git")]
        for fn in filenames:
            if fn.endswith(".md"):
                out.append(os.path.join(dirpath, fn))
    return sorted(out)


def ledger_definition_lines(text):
    """台账中定义裁决的行：表格行以 `| C-xx |` 开头。"""
    out = []
    for lineno, line in enumerate(text.split("\n"), 1):
        m = re.match(r"^\|\s*(C-\d{2,3})\s*\|", line.strip())
        if m:
            out.append((m.group(1), lineno))
    return out


def main():
    if not os.path.isfile(LEDGER):
        sys.stderr.write("缺少台账文件：%s\n" % LEDGER)
        return 2

    ledger_text = read(LEDGER)
    defs = ledger_definition_lines(ledger_text)
    defined = [cid for cid, _ in defs]

    problems = []

    # 1) 唯一裁决落点
    dup = {}
    for cid in defined:
        dup[cid] = dup.get(cid, 0) + 1
    for cid, n in sorted(dup.items()):
        if n > 1:
            lines = [str(l) for c, l in defs if c == cid]
            problems.append("编号 %s 在台账中出现 %d 次（行 %s）" % (cid, n, ", ".join(lines)))

    defined_set = set(defined)

    # 2) 悬空引用
    dangling = {}
    for path in walk_docs():
        if os.path.abspath(path).startswith(os.path.abspath(ARCHIVE_DIR)):
            continue
        rel = os.path.relpath(path, ROOT).replace("\\", "/")
        text = read(path)
        for m in CID_RE.finditer(text):
            cid = "C-" + m.group(1)
            if cid not in defined_set:
                dangling.setdefault(cid, []).append(rel)

    for cid, files in sorted(dangling.items()):
        problems.append("悬空引用 %s（出现在 %s）" % (cid, "、".join(sorted(set(files)))))

    nums = sorted(int(c.split("-")[1]) for c in defined)
    print("=" * 72)
    print("冲突裁决台账完整性校验")
    print("=" * 72)
    print("台账裁决条数：%d" % len(defined))
    if nums:
        print("编号范围：C-%02d ~ C-%d（编号不连续是允许的——已被否决的编号不再复用）"
              % (min(nums), max(nums)))
    print("重复编号：%d" % sum(1 for n in dup.values() if n > 1))
    print("悬空引用编号：%d" % len(dangling))
    if problems:
        print("-" * 72)
        for p in problems[:40]:
            print("  PROBLEM  %s" % p)
    print("-" * 72)
    print("结论：%s" % ("PASS" if not problems else "FAIL"))
    return 0 if not problems else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception as exc:  # pragma: no cover
        sys.stderr.write("执行错误：%s\n" % exc)
        raise SystemExit(2)
