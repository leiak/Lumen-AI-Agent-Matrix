#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
旧路径清零校验（CI 门禁 · 对应 AI-C7 / M0-14）。

api-index.md §10 列出了 26 条"旧 → 新"路径迁移表中的旧路径字面量。
平台尚未发布，旧路径**一律不允许**出现在 docs/ 中（docs/_archive/ 除外——归档快照
保留原始内容是**预期的**）。

用法：
    python docs/contracts/_check_legacy_paths.py
    python docs/contracts/_check_legacy_paths.py --verbose   # 打印命中明细

退出码：0 = 无命中；1 = 有命中；2 = 执行错误
"""

from __future__ import annotations

import io
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
DOCS = os.path.dirname(HERE)
ROOT = os.path.dirname(DOCS)
ARCHIVE_DIR = os.path.join(DOCS, "_archive")

# 与 api-index.md §10 的迁移表一一对应
LEGACY_PATHS = [
    "/v1/agents/{agent_id}",
    "/v1/agents/{agent_id}/versions",
    "/v1/agents/{agent_id}/versions/{version}",
    "/v1/agents/{agent_id}/versions/{version}/deprecate",
    "/v1/agents/{agent_id}/credentials",
    "/v1/agents/{agent_id}/credentials/{cred_id}",
    "/v1/agents/{agent_id}/credentials/rotate",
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
    "/v1/alert-rules/{rule_id}",
    "/v1/calls",
    "/v1/events/stream",
    "/v1/orchestrations/{orc_id}",
    "/v1/orchestrations/{orc_id}/validate",
    "/v1/orchestrations/{orc_id}/run",
    "/v1/health",
    "/v1/invoke",
    "/v1/ws/events",
]


def walk_docs():
    out = []
    for dirpath, dirnames, filenames in os.walk(DOCS):
        dirnames[:] = [d for d in dirnames if d not in ("__pycache__", ".git")]
        for fn in filenames:
            if fn.endswith(".md"):
                out.append(os.path.join(dirpath, fn))
    return sorted(out)


def main():
    hits = []
    scanned = 0
    for path in walk_docs():
        if os.path.abspath(path).startswith(os.path.abspath(ARCHIVE_DIR)):
            continue
        scanned += 1
        rel = os.path.relpath(path, ROOT).replace("\\", "/")
        with io.open(path, encoding="utf-8") as fh:
            for lineno, line in enumerate(fh, 1):
                for lp in LEGACY_PATHS:
                    # 只命中被反引号包裹的完整字面量（避免误伤正文中的片段描述）
                    if "`" + lp + "`" in line:
                        hits.append("%s:%d  `%s`" % (rel, lineno, lp))

    print("=" * 72)
    print("旧路径字面量清零校验")
    print("=" * 72)
    print("扫描文件数：%d（已排除 docs/_archive/）" % scanned)
    print("受检旧路径数：%d" % len(LEGACY_PATHS))
    print("命中数：%d" % len(hits))
    if hits:
        for h in hits[:50]:
            print("  HIT  %s" % h)
    print("-" * 72)
    print("结论：%s" % ("PASS" if not hits else "FAIL"))
    return 0 if not hits else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception as exc:  # pragma: no cover
        sys.stderr.write("执行错误：%s\n" % exc)
        raise SystemExit(2)
