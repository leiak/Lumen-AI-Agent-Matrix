#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把独立 JSON Schema 真源同步进 openapi.yaml 的生成区。

背景
----
openapi.yaml 必须能被 `openapi-spec-validator` **离线**校验，而该校验器无法解析
指向外部文件/URL 的 $ref。与此同时，agent-manifest.schema.json 与
orchestration.schema.json 必须是**唯一真源**（ADR-0002 契约冻结）。

因此采用「真源 + 镜像 + 同步 + 漂移校验」四件套：
  1. 真源：docs/contracts/agent-manifest.schema.json / orchestration.schema.json
  2. 镜像：openapi.yaml 中 # >>> BEGIN GENERATED: schemas >>> 区间
  3. 同步：本脚本（幂等）
  4. 漂移校验：verify-contracts.py 在 CI 中比对两者是否一致，不一致即失败

用法
----
    python docs/contracts/sync-openapi-schemas.py          # 同步
    python docs/contracts/sync-openapi-schemas.py --check  # 只校验，不写入（CI 用）

退出码：0 = 已同步/一致；1 = --check 模式下发现漂移；2 = 执行错误
"""

from __future__ import annotations

import io
import json
import os
import sys

try:
    import yaml
except ImportError:  # pragma: no cover
    sys.stderr.write("需要 pyyaml：pip install pyyaml\n")
    raise SystemExit(2)

HERE = os.path.dirname(os.path.abspath(__file__))
OPENAPI = os.path.join(HERE, "openapi.yaml")

BEGIN = "    # >>> BEGIN GENERATED: schemas >>>"
END = "    # >>> END GENERATED: schemas <<<"

# 真源文件 -> 组件名
SOURCES = [
    ("agent-manifest.schema.json", "AgentManifest"),
    ("orchestration.schema.json", "OrchestrationDsl"),
]


def build_block() -> str:
    chunks = [BEGIN]
    chunks.append(
        "    # 本区间由 sync-openapi-schemas.py 生成，勿手工编辑。"
    )
    chunks.append(
        "    # 真源见同目录 agent-manifest.schema.json / orchestration.schema.json；"
    )
    chunks.append(
        "    # CI 用 verify-contracts.py --check 校验镜像与真源逐字节一致。"
    )
    for filename, component in SOURCES:
        path = os.path.join(HERE, filename)
        with io.open(path, encoding="utf-8") as fh:
            data = json.load(fh)
        chunks.append("    # --- 真源：%s ---" % filename)
        dumped = yaml.safe_dump(
            data,
            allow_unicode=True,
            default_flow_style=False,
            sort_keys=False,
            width=100,
        ).rstrip("\n")
        # 缩进层级：schemas(2) > 组件名(4) > 组件内容(6)
        chunks.append("    %s:" % component)
        chunks.append("\n".join("      " + ln for ln in dumped.splitlines()))
    chunks.append(END)
    return "\n".join(chunks)


def main() -> int:
    check_only = "--check" in sys.argv[1:]
    with io.open(OPENAPI, encoding="utf-8") as fh:
        content = fh.read()

    if BEGIN not in content or END not in content:
        sys.stderr.write("openapi.yaml 缺少生成区标记，请检查 %s / %s\n" % (BEGIN, END))
        return 2

    head, rest = content.split(BEGIN, 1)
    _, tail = rest.split(END, 1)
    new_block = build_block()
    new_content = head + new_block + tail

    if check_only:
        if new_content != content:
            sys.stderr.write(
                "FAIL: openapi.yaml 的内嵌 schema 镜像与真源不一致。\n"
                "      请运行: python docs/contracts/sync-openapi-schemas.py\n"
            )
            return 1
        print("OK: openapi.yaml 内嵌 schema 镜像与真源一致")
        return 0

    if new_content == content:
        print("OK: openapi.yaml 已是最新（无变化）")
        return 0

    with io.open(OPENAPI, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(new_content)
    print("已更新: %s" % OPENAPI)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
