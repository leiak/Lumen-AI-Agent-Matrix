#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
重新生成 0001_baseline.sql 的 DDL 块（与 docs/data/database-ddl.sql 逐字节一致）。

为什么需要它：
    迁移文件头写明「DDL 块**必须与 database-ddl.sql 逐字节一致**，改基线要同时改两处，
    且只能通过"改真源 → 重新生成本文件"的方式（禁止手改本文件）」——
    但仓库里**没有**这个生成器，于是"重新生成"只能靠人手复制粘贴，
    NM-3 门禁一旦红了没人知道该怎么修。

本脚本是那条流程的可执行版本：
    1. 读取真源 docs/data/database-ddl.sql；
    2. 定位 0001_baseline.sql 里的 `-- >>> BEGIN DDL-BASELINE` / `-- <<< END DDL-BASELINE` 标记；
    3. 用真源内容整体替换标记之间的块；
    4. 写回并复跑 NM-3 校验。

用法：
    python tools/contract-check/regen_baseline_ddl.py           # 生成
    python tools/contract-check/regen_baseline_ddl.py --check   # 只校验（不改文件）

退出码：0 = 通过；1 = 有问题；2 = 执行错误
"""

from __future__ import annotations

import os
import re
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # pragma: no cover
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
BASELINE = os.path.join(ROOT, "docs", "data", "migrations", "0001_baseline.sql")
DDL = os.path.join(ROOT, "docs", "data", "database-ddl.sql")

BEGIN_MARK = re.compile(r"^-- >>> BEGIN DDL-BASELINE.*$", re.M)
END_MARK = re.compile(r"^-- <<< END DDL-BASELINE.*$", re.M)


def read(path: str) -> str:
    with open(path, encoding="utf-8") as handle:
        return handle.read()


def main() -> int:
    check_only = "--check" in sys.argv[1:]

    if not os.path.isfile(BASELINE):
        sys.stderr.write("缺少基线迁移：%s\n" % BASELINE)
        return 2
    if not os.path.isfile(DDL):
        sys.stderr.write("缺少 DDL 真源：%s\n" % DDL)
        return 2

    baseline = read(BASELINE)
    ddl = read(DDL)

    begin = BEGIN_MARK.search(baseline)
    end = END_MARK.search(baseline)
    if begin is None or end is None:
        sys.stderr.write("0001_baseline.sql 缺少 DDL 块标记（无法定位替换区间）\n")
        return 2

    current_block = baseline[begin.end() : end.start()]
    target_block = "\n" + ddl.strip("\n") + "\n"

    if current_block.strip("\n") == ddl.strip("\n"):
        print("基线 DDL 块与真源一致，无需重写。")
        return 0

    if check_only:
        sys.stderr.write("基线 DDL 块与真源**不一致**——请运行：python tools/contract-check/regen_baseline_ddl.py\n")
        return 1

    updated = baseline[: begin.end()] + target_block + baseline[end.start() :]
    with open(BASELINE, "w", encoding="utf-8", newline="") as handle:
        handle.write(updated)

    # 复验：重新读回比对，避免"写进去的东西不对"这种静默失败。
    verify = read(BASELINE)
    v_begin = BEGIN_MARK.search(verify)
    v_end = END_MARK.search(verify)
    if v_begin is None or v_end is None:
        sys.stderr.write("重写后标记丢失，请人工检查 %s\n" % BASELINE)
        return 2
    if verify[v_begin.end() : v_end.start()].strip("\n") != ddl.strip("\n"):
        sys.stderr.write("重写后仍不一致，请人工检查 %s\n" % BASELINE)
        return 1

    print("已重新生成 0001_baseline.sql 的 DDL 块（%d 字节）。" % len(target_block.encode("utf-8")))
    return 0


if __name__ == "__main__":
    sys.exit(main())
