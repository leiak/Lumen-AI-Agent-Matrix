#!/usr/bin/env python3
"""文档规模统计同步器（SS-1~SS-6）。

**为什么需要它**：`docs/README.md` 与根 `README.md` 里的"篇数 / 行数 / 字节数 /
脚本数"是**可被机器重算**的事实，却长期靠手抄——prettier 重排一次表格、或者新增
一个校验脚本，这些数字就悄悄过期了，而过期不会让任何环节报错。

本脚本把这些数字变成**可校验的派生量**：

    python tools/contract-check/sync_doc_stats.py            # 改写（就地修正）
    python tools/contract-check/sync_doc_stats.py --check    # 只校验（CI 门禁）

规则 SS-1：§2 清单里每一行的"行数"必须等于该 Markdown 文件的真实行数。
规则 SS-2：§4.1 每份机器可读产物的"规模"必须等于真实字节数。
规则 SS-3：`docs/README.md` 与根 `README.md` 的规模行必须与重算结果一致。
规则 SS-4：`docs/README.md` §4.2 列出的校验脚本必须与磁盘上真实存在的脚本一致
          （既不许漏登记，也不许登记了不存在的文件）。
规则 SS-5：`docs/` 下每篇 Markdown 都必须在 §2 清单里出现（漏登记 = 门禁失败）。
          豁免：`docs/README.md` 本文件（行数随本次编辑变动）、§2.5 的**分组登记**
          （`adr/`、`roadmap/` 整组登记，由 ADR 编号连续性门禁另行守护）、
          `_archive/` 快照（按"5 篇原文"整组登记，且是只读豁免区）。
规则 SS-6：§4.2 登记的生成器必须真实存在，且磁盘上的生成器必须都已登记
          （与 SS-4 对称——"生成器数量"同样是派生量，不许手写常量）。
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PRETTIER_BIN = ROOT / "node_modules" / "prettier" / "bin" / "prettier.cjs"
DOCS_README = ROOT / "docs" / "README.md"
ROOT_README = ROOT / "README.md"

LINK_RE = re.compile(r"\]\(\./([^)]+?)\)")
NUMBER_RE = re.compile(r"^[\d,]+$")
ARTIFACT_RE = re.compile(r"`([^`]+\.(?:yaml|json|sql))`")
SCRIPT_RE = re.compile(r"`([^`]+\.(?:py|sh|ts|js))`")
# 生成器在 §4.2 里不是表格行，而是 `> ① \`path\`——说明` 这样的引用块条目。
GENERATOR_RE = re.compile(r"^>\s*[①②③④⑤⑥⑦⑧⑨⑩]\s+`([^`]+)`")


def read_lines(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8").splitlines()


def count_lines(path: Path) -> int:
    return len(path.read_text(encoding="utf-8").splitlines())


def md_files_under_docs() -> list[Path]:
    return sorted(
        p for p in (ROOT / "docs").rglob("*.md") if p.is_file() and "node_modules" not in p.parts
    )


def section(lines: list[str], heading: str) -> list[str]:
    """取某个 `### x.y` 小节的正文行（到下一个同级小节为止）。"""
    out: list[str] = []
    inside = False
    for line in lines:
        if line.startswith("### "):
            if inside:
                break
            inside = line.startswith(heading)
            continue
        if inside:
            out.append(line)
    return out


def table_cells(line: str) -> list[str]:
    return [c.strip() for c in line.strip().strip("|").split("|")]


def is_doc_row(line: str) -> bool:
    """是否是 §2 文档清单行：`| [名字](./路径.md) | 定位 | 行数 |`。"""
    if not line.lstrip().startswith("|"):
        return False
    cells = table_cells(line)
    if len(cells) < 2:
        return False
    return bool(LINK_RE.search(cells[0])) and bool(NUMBER_RE.match(cells[-1]))


def doc_row_targets(lines: list[str]) -> dict[str, int]:
    """返回 {相对路径: 行号索引}，用于改写。"""
    out: dict[str, int] = {}
    for index, line in enumerate(lines):
        if not is_doc_row(line):
            continue
        cells = table_cells(line)
        match = LINK_RE.search(cells[0])
        if match:
            out[match.group(1)] = index
    return out


def artifact_paths(lines: list[str]) -> list[str]:
    """§4.1 产物表里的路径（反引号包裹的仓库相对路径），去重且保持表内顺序。"""
    paths: list[str] = []
    for line in section(lines, "### 4.1"):
        if not line.lstrip().startswith("|"):
            continue
        cells = table_cells(line)
        if len(cells) < 3:
            continue
        match = ARTIFACT_RE.search(cells[1])
        if match and (ROOT / match.group(1)).exists() and match.group(1) not in paths:
            paths.append(match.group(1))
    return paths


def script_paths(lines: list[str]) -> list[str]:
    """§4.2 脚本表里的路径。"""
    paths: list[str] = []
    for line in section(lines, "### 4.2"):
        if not line.lstrip().startswith("|"):
            continue
        cells = table_cells(line)
        if len(cells) < 3:
            continue
        match = SCRIPT_RE.search(cells[0])
        if match and match.group(1) not in paths:
            paths.append(match.group(1))
    return paths


def generator_paths(lines: list[str]) -> list[str]:
    """§4.2 生成器清单里的路径。

    **为什么单独数一遍而不是手写常量**：生成器数量是**派生量**——
    文档里登记了几个生成器，磁盘上就该有几个。手写常量必然在某次新增
    生成器后过期，而过期只会让"当前状态"那一行少报一个，
    没人会发现——所以这里从 §4.2 的登记条目里数。
    """
    paths: list[str] = []
    for line in section(lines, "### 4.2"):
        match = GENERATOR_RE.match(line.strip())
        if match and match.group(1) not in paths:
            paths.append(match.group(1))
    return paths


def human(n: int) -> str:
    return f"{n:,}"


def normalize_for_compare(lines: list[str]) -> list[str]:
    """比较用的**规范化**：表格行按单元格去空白，其余行去首尾空白。

    **为什么需要它**：本脚本改写的全部是**表格单元格里的数字**，而数字位数一变，
    prettier 就会重排整张表的列宽——那是**格式**差异，不是**事实**差异。
    若按原始行逐行比较，改写与格式化会互相打架（sync 改完 → prettier 重排 →
    sync --check 又判定为漂移 → 门禁红，而事实其实是对的）。
    规范化之后：**事实差异**（数字真的过期了）照样被抓出来，**格式差异**一律放过，
    格式的**唯一负责人**是 prettier。
    """
    out: list[str] = []
    for line in lines:
        stripped = line.strip()
        if stripped.startswith("|"):
            cells = [c.strip() for c in stripped.strip("|").split("|")]
            out.append("| " + " | ".join(cells) + " |")
        else:
            out.append(stripped)
    return out


def prettier_align(paths: list[Path]) -> None:
    """把写出来的表格重新对齐（best-effort，失败不阻断改写本身）。

    数字位数变化会打乱列宽；本脚本只负责**改事实**，**排版**交给 prettier。
    改写完就地调一次 prettier，保证"跑完 sync 之后仓库直接就是门禁通过态"。
    """
    targets = [p for p in paths if p.exists()]
    if not targets or not PRETTIER_BIN.exists():
        return
    try:
        subprocess.run(
            ["node", str(PRETTIER_BIN), "--write", *[str(p) for p in targets]],
            cwd=ROOT,
            check=True,
            capture_output=True,
            text=True,
        )
    except (OSError, subprocess.CalledProcessError) as exc:
        print(
            f"[warn] prettier 对齐失败，可手动执行 `pnpm format` 后重跑：{exc}",
            file=sys.stderr,
        )


def doc_stats() -> tuple[int, int]:
    files = md_files_under_docs()
    return len(files), sum(count_lines(p) for p in files)


def artifact_stats() -> tuple[int, int]:
    """返回 (份数, 总行数)。"""
    paths = artifact_paths(read_lines(DOCS_README))
    return len(paths), sum(count_lines(ROOT / p) for p in paths)


def rewrite_doc_rows(lines: list[str]) -> list[str]:
    """把 §2 每行的"行数"改成真实值（SS-1）。

    **就地替换最后一个单元格的内容**，不重建整行——这样表格的列对齐（由
    prettier 负责）不会被本脚本打乱，两者可以稳定共存。
    """
    out = list(lines)
    for relative, index in doc_row_targets(lines).items():
        target = ROOT / "docs" / relative
        if not target.is_file():
            # 目录型链接（如 ./_archive/）统计的是"整组行数"，不在本脚本职责内
            continue
        out[index] = re.sub(
            r"(\|\s*)[\d,]+(\s*\|\s*)$",
            lambda m: f"{m.group(1)}{count_lines(target)}{m.group(2)}",
            out[index],
        )
    return out


def rewrite_artifact_sizes(lines: list[str]) -> list[str]:
    """把 §4.1 每行的"规模"改成真实字节数（SS-2）。"""
    out = list(lines)
    in_41 = False
    for index, line in enumerate(out):
        if line.startswith("### "):
            in_41 = line.startswith("### 4.1")
            continue
        if not in_41 or not line.lstrip().startswith("|"):
            continue
        cells = table_cells(line)
        if len(cells) < 3:
            continue
        match = ARTIFACT_RE.search(cells[1])
        if not match:
            continue
        target = ROOT / match.group(1)
        if not target.exists():
            continue
        out[index] = re.sub(
            r"(\|\s*)[\d,]+(\s*B\s*\|\s*)$",
            lambda m: f"{m.group(1)}{human(target.stat().st_size)}{m.group(2)}",
            out[index],
        )
    return out


def rewrite_docs_scale(lines: list[str], md_count: int, md_lines: int) -> list[str]:
    """把 docs/README.md 的『规模』行改成重算值（SS-3）。"""
    artifact_count, artifact_lines = artifact_stats()
    script_count = len(script_paths(lines))
    generator_count = len(generator_paths(lines))
    pattern = re.compile(
        r"\*\*规模\*\*：\d+ 篇 Markdown（[\d,]+ 行，含 \d+ 篇归档快照）"
        r"\+ \d+ 份机器可读契约产物（[\d,]+ 行）\+ \d+ 个校验脚本 \+ \d+ 个生成器。"
    )
    replacement = (
        f"**规模**：{md_count} 篇 Markdown（{human(md_lines)} 行，含 6 篇归档快照）"
        f"+ {artifact_count} 份机器可读契约产物（{human(artifact_lines)} 行）"
        f"+ {script_count} 个校验脚本 + {generator_count} 个生成器。"
    )
    out = []
    replaced = False
    for line in lines:
        if not replaced and pattern.search(line):
            out.append(pattern.sub(replacement, line))
            replaced = True
        else:
            out.append(line)
    if not replaced:
        print("[warn] docs/README.md 未找到『规模』行，需人工核对", file=sys.stderr)
    return out


def root_readme_totals() -> tuple[int, int]:
    """根 README 的总篇数与总行数（docs/ + 根 README + VERIFICATION.md）。"""
    docs_count, docs_lines = doc_stats()
    extra = [ROOT_README, ROOT / "VERIFICATION.md"]
    existing = [f for f in extra if f.exists()]
    return docs_count + len(existing), docs_lines + sum(count_lines(f) for f in existing)


def rewrite_root_readme(lines: list[str], md_count: int) -> list[str]:
    """把根 README 的规模数字改成重算值（SS-3）。"""
    artifact_count, artifact_lines = artifact_stats()
    script_count = len(script_paths(read_lines(DOCS_README)))
    generator_count = len(generator_paths(read_lines(DOCS_README)))
    total_count, total_lines = root_readme_totals()

    out = []
    for line in lines:
        stripped = line.strip()
        if stripped.startswith("**当前状态**："):
            out.append(
                "**当前状态**：**规范体系已冻结，M0 工程基座已就位，M1 已落地八条切片，"
                "M2 运行期切片已落地，M3 观测与告警切片已落地，M5 保留期清理切片、"
                "M5 异步任务执行切片与 M5 灰度演练/容量稳态自检已落地，"
                "M2 / M4 的阶段进度与出口判定已逐条补齐，"
                "任务终态审计（OI-09 / C-151）与平台路由开销测量载体（OI-11 / C-152）已落地**。"
                f"本仓库当前交付的是 **{total_count} 篇规范文档（{human(total_lines)} 行，含 6 篇归档快照）"
                f"+ {artifact_count} 份机器可读契约产物 + {script_count} 个校验脚本"
                f" + {generator_count} 个生成器**"
                "——契约、代码骨架、CI 门禁与迁移链均已就绪；"
                "**注册**、**版本生命周期 + 部署参数（灰度权重）**、**部署期望态迁移**、**出向凭证**、"
                "**入向凭证**、**自举凭证**、**观测态（心跳 / 状态上报 / 裁决 / 探测）**"
                "与**智能体目录（CRUD + 建版本）**八条切片，"
                "以及 **M2 运行期切片**（同步调用 / 流式调用 / 异步任务 / 灰度选路 / 限额 / 幂等 / "
                "出向签名 / 结果外置）、"
                "**M3 观测与告警切片**（调用流水 / 调用链 / 审计事件 / 告警规则 / 告警实例 / "
                "智能体指标 / 智能体日志 / 告警评估引擎）、"
                "**M5 保留期清理切片**（保留期策略 / 清理目标 / 逐租户分批清理 / 清理审计）、"
                "**M5 异步任务执行切片**（任务状态机 / 轮询器 / 执行器 / 结果外置 / 独立执行进程）"
                "与**M5 灰度演练 / 容量稳态自检**（回滚 / 吊销实栈演练 + k6 稳态两段式）、"
                "**M2 / M4 阶段进度与出口判定**（逐条 ✅ / ⚠️ / ❌ 判定）"
                "与**任务终态审计**（`task.finish` 同事务留痕 / OI-09 → C-151）"
                "与**平台路由开销的测量载体**（响应头 `X-Platform-Route-Overhead-Ms` + k6 "
                "`steady_route_overhead` 场景 / OI-11 → C-152）"
                "（领域内核 / 用例 / HTTP 端点 / 契约测试）已实现并被门禁守护，其余平台能力待后续里程碑。"
            )
        elif stripped.startswith("| **规范文档**"):
            # 就地替换数字，保留该行其余部分（含 prettier 的列对齐）
            out.append(
                re.sub(
                    r"\|\s*\d+ 篇 Markdown，[\d,]+ 行",
                    f"| {total_count} 篇 Markdown，{human(total_lines)} 行",
                    line,
                )
            )
        elif stripped.startswith("| **机器可读契约**"):
            out.append(
                re.sub(r"共 [\d,]+ 行", f"共 {human(artifact_lines)} 行", line)
            )
        elif stripped.startswith("| **校验脚本**"):
            out.append(re.sub(r"\|\s*\d+ 个：", f"| {script_count} 个：", line))
        else:
            out.append(line)
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description="文档规模统计同步器")
    parser.add_argument("--check", action="store_true", help="只校验，不改写")
    args = parser.parse_args()

    original = read_lines(DOCS_README)
    md_count, md_lines = doc_stats()

    updated = rewrite_artifact_sizes(original)
    updated = rewrite_doc_rows(updated)
    updated = rewrite_docs_scale(updated, md_count, md_lines)

    root_original = read_lines(ROOT_README)
    root_updated = rewrite_root_readme(root_original, md_count)
    root_changed = root_updated != root_original

    # SS-4：§4.2 登记的脚本必须真实存在，且磁盘上的校验脚本必须都已登记
    registered_scripts = script_paths(original)
    missing = [p for p in registered_scripts if not (ROOT / p).exists()]
    if missing:
        print("[FAIL] §4.2 登记了不存在的脚本：")
        for path in missing:
            print(f"       - {path}")
        return 1

    on_disk = sorted(
        p.relative_to(ROOT).as_posix()
        for p in list((ROOT / "tools" / "contract-check").glob("*.py"))
        + list((ROOT / "tools" / "contract-check").glob("*.sh"))
        + list((ROOT / "docs").rglob("*.py"))
        if "_archive" not in p.parts and "_gen_api_index_table.py" not in p.name
    )
    unregistered = [p for p in on_disk if p not in set(registered_scripts)]
    if unregistered:
        print("[FAIL] 以下校验脚本未登记进 docs/README.md §4.2：")
        for path in unregistered:
            print(f"       - {path}")
        return 1

    # SS-6：§4.2 登记的生成器必须真实存在，且磁盘上的生成器必须都已登记
    #（与 SS-4 对称：脚本不许漏登记，生成器同样不许）
    registered_generators = generator_paths(original)
    missing_generators = [p for p in registered_generators if not (ROOT / p).exists()]
    if missing_generators:
        print("[FAIL] §4.2 登记了不存在的生成器：")
        for path in missing_generators:
            print(f"       - {path}")
        return 1

    on_disk_generators = sorted(
        p.relative_to(ROOT).as_posix()
        for p in list((ROOT / "tools" / "codegen").glob("*.ts"))
        + list((ROOT / "docs" / "contracts").glob("_gen_*.py"))
    )
    unregistered_generators = [
        p for p in on_disk_generators if p not in set(registered_generators)
    ]
    if unregistered_generators:
        print("[FAIL] 以下生成器未登记进 docs/README.md §4.2：")
        for path in unregistered_generators:
            print(f"       - {path}")
        return 1

    # SS-5：docs/ 下每篇 Markdown 都必须在 §2 清单里出现（分组登记的目录除外）
    registered_docs = set(doc_row_targets(original).keys())
    group_prefixes = ("adr/", "roadmap/", "_archive/")
    unregistered_docs = []
    for path in md_files_under_docs():
        relative = path.relative_to(ROOT / "docs").as_posix()
        if relative in registered_docs or path == DOCS_README:
            continue
        if relative.startswith(group_prefixes):
            continue
        unregistered_docs.append(relative)
    if unregistered_docs:
        print("[FAIL] 以下文档未登记进 docs/README.md §2 清单：")
        for path in unregistered_docs:
            print(f"       - {path}")
        return 1

    changed = updated != original
    if args.check:
        # 比较用规范化：只判**事实**漂移，不判 prettier 的列宽重排
        drifted = normalize_for_compare(updated) != normalize_for_compare(original)
        root_drifted = normalize_for_compare(root_updated) != normalize_for_compare(root_original)
        if drifted or root_drifted:
            print("[DRIFT] 文档规模统计与实际不一致。")
            for before, after in zip(original, updated):
                if before != after:
                    print(f"  - {before}")
                    print(f"  + {after}")
            for before, after in zip(root_original, root_updated):
                if before != after:
                    print(f"  - {before}")
                    print(f"  + {after}")
            return 1
        artifact_count, artifact_lines = artifact_stats()
        print(
            f"[OK]    文档规模统计一致：{md_count} 篇 Markdown / {human(md_lines)} 行；"
            f"产物 {artifact_count} 份 / {human(artifact_lines)} 行；"
            f"校验脚本 {len(registered_scripts)} 个；生成器 {len(registered_generators)} 个"
        )
        return 0

    if changed:
        DOCS_README.write_text("\n".join(updated) + "\n", encoding="utf-8")
        print(f"[WRITE] {DOCS_README.relative_to(ROOT).as_posix()}")
    else:
        print("[OK]    docs/README.md 无需改动")
    if root_changed:
        ROOT_README.write_text("\n".join(root_updated) + "\n", encoding="utf-8")
        print(f"[WRITE] {ROOT_README.relative_to(ROOT).as_posix()}")
    else:
        print("[OK]    README.md 无需改动")

    # 数字位数变化会打乱列宽：排版交给 prettier，改写完就地对齐
    prettier_align([DOCS_README, ROOT_README])

    artifact_count, artifact_lines = artifact_stats()
    print(
        f"       Markdown {md_count} 篇 / {human(md_lines)} 行；"
        f"产物 {artifact_count} 份 / {human(artifact_lines)} 行；"
        f"校验脚本 {len(registered_scripts)} 个；生成器 {len(registered_generators)} 个"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
