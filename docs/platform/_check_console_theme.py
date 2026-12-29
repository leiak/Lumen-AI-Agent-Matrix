#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
控制台主题机检（VS-C1 ~ VS-C3，CI 门禁）。

**为什么需要它**：控制台视觉规范 §3 的色板是**两份**东西——文档里的
`console-visual-spec.md` 与代码里的 `apps/console/src/styles/tokens.css`。
两者一旦漂移（改了 CSS 没改文档、或者改了文档没改 CSS），人眼是查不出来的：
色板是几十个色值，靠"读一遍"永远漏。而色板漂移的后果是**对比度不达标**
（暗色模式下的正文可能掉到 3:1 以下）或者**状态色互相撞车**（`unknown`
和 `disabled` 变成同一个灰），这类问题只有机器能稳定地、每次都查。

校验三件事：

  1) **VS-C1 色板完整性**——文档 §3 的每张色表与令牌文件**双向**一致：
     - 文档每行都必须有**令牌名 + 亮色 + 暗色**三样，缺一即失败；
     - 令牌必须在 CSS 的 `:root`（亮）与 `[data-theme="dark"]`（暗）**两处**都存在；
     - 文档里写的亮 / 暗色值必须与 CSS **逐字相等**（大小写不敏感）；
     - CSS 里出现、而文档没有登记的色令牌，同样算失败（防止"代码里悄悄
       加了一个颜色，文档永远不知道"）。
  2) **VS-C2 色值唯一性**——状态色**族内**不得有重复色值。族有四族：
     期望态 3 / 观测态 5 / 严重级 3 / 通用 5。**族内**而不是全局：
     期望态的 `active`（绿）与观测态的 `online`（绿）同色是**设计如此**，
     VS-04 靠**形状**（方块 vs 圆点）把两者分开；把"跨族同色"判成违规，
     就会逼着设计去发明第二套绿色，那才是真正的错误。
     外加 **VS-09**：`unknown` 与 `disabled` 不得同色，且明度差
     （CIE ΔL\*）≥ 15——"不知道"和"人为关掉"必须一眼分得开。
  3) **VS-C3 对比度**——徽章文字 / 徽章底色 ≥ 4.5:1；正文文字（`primary` /
     `secondary` / `muted` 三个前景令牌）对页面 / 卡片 / 次要底色三种底色
     ≥ 4.5:1。阈值**从 §3.8 的对比度表读出**，不写死在脚本里——文档改阈值，
     门禁跟着改，不会出现"脚本按 4.5 判、文档写 3:1"的静默分叉。

用法：
    python docs/platform/_check_console_theme.py
    python docs/platform/_check_console_theme.py --verbose   # 打印逐对比度明细

退出码：0 = 通过；1 = 有违约；2 = 执行错误
"""

from __future__ import annotations

import io
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
SPEC = os.path.join(HERE, "console-visual-spec.md")
CSS = os.path.join(ROOT, "apps", "console", "src", "styles", "tokens.css")

HEX_RE = re.compile(r"#([0-9a-fA-F]{6})")
TOKEN_RE = re.compile(r"(--vs-[a-z0-9-]+)")
CELL_HEX_RE = re.compile(r"^#[0-9a-f]{6}$")
SEP_RE = re.compile(r"^:?-{2,}:?$")

# VS-09 的明度差下限（CIE ΔL*）。`unknown` 与 `disabled` 必须是两个
# **感知上分得开**的灰，而不是"两个看起来差不多的灰"。
VS09_MIN_DELTA_L = 15.0

# §3 各表的列布局。索引是单元格在 `split("|")` 去首尾后的位置。
# `rows` 是该表**应有的行数**——VS-C1 的"完整性"包含"不多不少"。
TABLES = (
    {
        "id": "3.1",
        "name": "中性色",
        "family": None,
        "cols": {"token": 0, "light": 1, "dark": 2},
        "rows": 8,
    },
    {
        "id": "3.2",
        "name": "期望态色",
        "family": "期望态",
        "cols": {"name": 0, "token": 2, "light": 3, "dark": 4},
        "rows": 3,
    },
    {
        "id": "3.3",
        "name": "观测态色",
        "family": "观测态",
        "cols": {"name": 0, "token": 2, "light": 3, "dark": 4},
        "rows": 5,
    },
    {
        "id": "3.4",
        "name": "告警严重级色",
        "family": "严重级",
        "cols": {"name": 0, "token": 1, "light": 2, "dark": 3},
        "rows": 3,
    },
    {
        "id": "3.5",
        "name": "通用语义色",
        "family": "通用",
        "cols": {"name": 0, "token": 1, "light": 2, "dark": 3},
        "rows": 5,
    },
    {
        "id": "3.6",
        "name": "图表序列色",
        "family": None,
        "cols": {"index": 0, "token": 1, "light": 2, "dark": 3},
        "rows": 8,
    },
    {
        "id": "3.7",
        "name": "徽章色",
        "family": None,
        "cols": {
            "name": 0,
            "bg_token": 1,
            "fg_token": 2,
            "light_bg": 3,
            "light_fg": 4,
            "dark_bg": 5,
            "dark_fg": 6,
        },
        "rows": 6,
    },
)

# VS-C2 的"状态色集合"——只有这四族参与族内唯一性判定。
STATE_FAMILIES = ("期望态", "观测态", "严重级", "通用")

# 徽章语义 → 令牌后缀（§3.7 的行名到 CSS 令牌名的映射由文档给出，
# 这里只用于在报错时给出可读的名字）。
LIGHT = ":root"
DARK = '[data-theme="dark"]'


# --------------------------------------------------------------------------
# 颜色工具（WCAG 2.x 相对亮度与对比度）
# --------------------------------------------------------------------------


def _srgb_to_linear(channel: float) -> float:
    if channel <= 0.03928:
        return channel / 12.92
    return ((channel + 0.055) / 1.055) ** 2.4


def _channels(hex_color: str) -> tuple[float, float, float]:
    value = hex_color.lstrip("#")
    return tuple(int(value[i : i + 2], 16) / 255.0 for i in (0, 2, 4))  # type: ignore[return-value]


def relative_luminance(hex_color: str) -> float:
    """WCAG 2.x 相对亮度。"""
    r, g, b = _channels(hex_color)
    return 0.2126 * _srgb_to_linear(r) + 0.7152 * _srgb_to_linear(g) + 0.0722 * _srgb_to_linear(b)


def contrast_ratio(a: str, b: str) -> float:
    """对比度 (hi + 0.05) / (lo + 0.05)。"""
    la, lb = relative_luminance(a), relative_luminance(b)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)


def lightness_lstar(hex_color: str) -> float:
    """CIE L*（感知明度，0 = 黑，100 = 白）。"""
    y = relative_luminance(hex_color)
    if y > 0.008856:
        return 116.0 * (y ** (1.0 / 3.0)) - 16.0
    return 903.3 * y


# --------------------------------------------------------------------------
# 解析
# --------------------------------------------------------------------------


def read_text(path: str) -> str:
    with io.open(path, encoding="utf-8") as fh:
        return fh.read()


def parse_css(path: str) -> dict:
    """返回 {选择器: {令牌名: 值}}，只取 `:root` 与 `[data-theme="dark"]`。"""
    text = read_text(path)
    blocks: dict = {}
    pattern = re.compile(r"(:root|\[data-theme=\"dark\"\])\s*\{([^}]*)\}", re.S)
    for selector, body in pattern.findall(text):
        tokens: dict = {}
        for name, value in re.findall(r"(--vs-[a-z0-9-]+)\s*:\s*([^;]+);", body):
            tokens[name] = value.strip().lower()
        blocks[selector] = tokens
    return blocks


def parse_sections(text: str) -> dict:
    """返回 {"3.1": [行, ...], ...}，每个 §3.x 小节的正文行。"""
    sections: dict = {}
    current = None
    for line in text.split("\n"):
        heading = re.match(r"^###\s+(3\.\d+)\s", line)
        if heading:
            current = heading.group(1)
            sections[current] = []
            continue
        if re.match(r"^#{1,3}\s", line):
            current = None
            continue
        if current is not None:
            sections[current].append(line)
    return sections


def split_cells(line: str) -> list:
    return [cell.strip() for cell in line.strip().strip("|").split("|")]


def table_rows(lines: list) -> list:
    """取表格的数据行（跳过表头与分隔行）。"""
    rows = []
    for line in lines:
        if not line.lstrip().startswith("|"):
            continue
        cells = split_cells(line)
        if not cells or all(SEP_RE.match(cell) for cell in cells if cell):
            continue
        if all(SEP_RE.match(cell) for cell in cells):
            continue
        rows.append(cells)
    # 第一行是表头
    return rows[1:] if rows else []


def cell_text(cells: list, index) -> str:
    if index is None or index >= len(cells):
        return ""
    return cells[index]


def cell_label(cells: list, index) -> str:
    """取一格的**可读名**——去掉反引号，让报错信息里是 `unknown` 而不是 `` `unknown` ``。"""
    return cell_text(cells, index).strip().strip("`").strip()


def cell_token(cells: list, index) -> str:
    match = TOKEN_RE.search(cell_text(cells, index))
    return match.group(1) if match else ""


def cell_hex(cells: list, index):
    match = HEX_RE.search(cell_text(cells, index))
    return "#" + match.group(1).lower() if match else None


def parse_thresholds(lines: list) -> dict:
    """从 §3.8 的对比度表读出阈值。键：正文 / 徽章。"""
    thresholds = {}
    for cells in table_rows(lines):
        element = cell_text(cells, 0)
        match = re.search(r"(\d+(?:\.\d+)?)\s*:\s*1", cell_text(cells, 1))
        if not match:
            continue
        value = float(match.group(1))
        if element.startswith("正文文字"):
            thresholds["text"] = value
        elif element.startswith("状态徽章文字"):
            thresholds["badge"] = value
    return thresholds


# --------------------------------------------------------------------------
# 校验
# --------------------------------------------------------------------------


def check_c1(tables: list, css: dict, doc_tokens: set) -> list:
    """VS-C1 色板完整性：文档 ↔ 令牌文件双向一致。"""
    problems = []
    css_color_tokens = set()
    for selector in (LIGHT, DARK):
        for name, value in css.get(selector, {}).items():
            if CELL_HEX_RE.match(value):
                css_color_tokens.add(name)

    for spec in tables:
        rows = spec["rows_parsed"]
        if len(rows) != spec["rows"]:
            problems.append(
                "VS-C1 §%s %s：应登记 %d 行，实际 %d 行"
                % (spec["id"], spec["name"], spec["rows"], len(rows))
            )
        for index, cells in enumerate(rows, start=1):
            label = cell_label(cells, spec["cols"].get("name", spec["cols"].get("index", 0)))
            if spec["id"] == "3.7":
                token_slots = [
                    ("bg", spec["cols"]["bg_token"], "bg"),
                    ("fg", spec["cols"]["fg_token"], "fg"),
                ]
                value_slots = [
                    ("bg", "light", spec["cols"]["light_bg"]),
                    ("fg", "light", spec["cols"]["light_fg"]),
                    ("bg", "dark", spec["cols"]["dark_bg"]),
                    ("fg", "dark", spec["cols"]["dark_fg"]),
                ]
            else:
                token_slots = [("main", spec["cols"]["token"], "main")]
                value_slots = [
                    ("main", "light", spec["cols"]["light"]),
                    ("main", "dark", spec["cols"]["dark"]),
                ]

            tokens = {}
            for role, index_cell, _kind in token_slots:
                name = cell_token(cells, index_cell)
                if not name:
                    problems.append(
                        "VS-C1 §%s 第 %d 行（%s）：缺少令牌名" % (spec["id"], index, label)
                    )
                    continue
                tokens[role] = name
                doc_tokens.add(name)
                for mode, selector in (("light", LIGHT), ("dark", DARK)):
                    if name not in css.get(selector, {}):
                        problems.append(
                            "VS-C1 §%s %s（%s）：令牌 %s 在 %s 中不存在"
                            % (spec["id"], label, name, "亮色" if mode == "light" else "暗色")
                        )

            for role, mode, index_cell in value_slots:
                hex_value = cell_hex(cells, index_cell)
                if hex_value is None:
                    problems.append(
                        "VS-C1 §%s 第 %d 行（%s）：缺少%s色值"
                        % (spec["id"], index, label, "亮" if mode == "light" else "暗")
                    )
                    continue
                name = tokens.get(role)
                if not name:
                    continue
                selector = LIGHT if mode == "light" else DARK
                actual = css.get(selector, {}).get(name)
                if actual is None:
                    continue
                if actual != hex_value:
                    problems.append(
                        "VS-C1 §%s %s：文档%s值 %s 与 %s 的 %s = %s 不一致"
                        % (
                            spec["id"],
                            label,
                            "亮" if mode == "light" else "暗",
                            hex_value.upper(),
                            name,
                            "亮" if mode == "light" else "暗",
                            actual.upper(),
                        )
                    )

    missing = sorted(css_color_tokens - doc_tokens)
    for name in missing:
        problems.append("VS-C1 %s：令牌文件里有色令牌，文档 §3 未登记" % name)
    extra = sorted(doc_tokens - css_color_tokens)
    for name in extra:
        problems.append("VS-C1 %s：文档登记了令牌，令牌文件里没有" % name)
    return problems


def check_c2(tables: list, css: dict) -> list:
    """VS-C2 色值唯一性（族内）+ VS-09（unknown / disabled 可区分）。"""
    problems = []
    by_family = {}
    for spec in tables:
        family = spec["family"]
        if family is None:
            continue
        entries = []
        for cells in spec["rows_parsed"]:
            label = cell_label(cells, spec["cols"].get("name", 0))
            token = cell_token(cells, spec["cols"]["token"])
            # 取**代码里真正在用的**色值，而不是文档里的：撞色是渲染出来的事实，
            # 不是文档上的一句描述。文档与代码不一致由 VS-C1 负责报。
            light = css.get(LIGHT, {}).get(token)
            dark = css.get(DARK, {}).get(token)
            entries.append((label, token, light, dark))
        by_family[family] = entries

    for family in STATE_FAMILIES:
        entries = by_family.get(family, [])
        for mode, index in (("亮色", 2), ("暗色", 3)):
            seen = {}
            for entry in entries:
                value = entry[index]
                if value is None:
                    continue
                if value in seen:
                    problems.append(
                        "VS-C2 %s 族内%s重复：%s 与 %s 同为 %s"
                        % (family, mode, seen[value], entry[0], value.upper())
                    )
                else:
                    seen[value] = entry[0]

    observed = {entry[0]: entry for entry in by_family.get("观测态", [])}
    if "unknown" in observed and "disabled" in observed:
        unknown = observed["unknown"]
        disabled = observed["disabled"]
        for mode, index in (("亮色", 2), ("暗色", 3)):
            if unknown[index] == disabled[index]:
                problems.append(
                    "VS-09 观测态 %s：unknown 与 disabled 同色（%s）"
                    % (mode, (unknown[index] or "").upper())
                )
        for mode, index in (("亮色", 2), ("暗色", 3)):
            if unknown[index] is None or disabled[index] is None:
                continue
            delta = abs(lightness_lstar(unknown[index]) - lightness_lstar(disabled[index]))
            if delta < VS09_MIN_DELTA_L:
                problems.append(
                    "VS-09 观测态 %s：unknown 与 disabled 明度差 ΔL* = %.1f < %.1f"
                    % (mode, delta, VS09_MIN_DELTA_L)
                )
    else:
        problems.append("VS-09 观测态：找不到 unknown / disabled 两行")
    return problems


def check_c3(tables: list, css: dict, thresholds: dict) -> list:
    """VS-C3 对比度：徽章与正文文字。"""
    problems = []
    text_threshold = thresholds.get("text")
    badge_threshold = thresholds.get("badge")
    if text_threshold is None:
        problems.append("VS-C3：§3.8 对比度表里找不到『正文文字』一行")
    if badge_threshold is None:
        problems.append("VS-C3：§3.8 对比度表里找不到『状态徽章文字 vs 徽章底色』一行")
    if text_threshold is None or badge_threshold is None:
        return problems

    badge_spec = None
    neutral_spec = None
    for spec in tables:
        if spec["id"] == "3.7":
            badge_spec = spec
        if spec["id"] == "3.1":
            neutral_spec = spec

    if badge_spec is not None:
        for cells in badge_spec["rows_parsed"]:
            label = cell_label(cells, badge_spec["cols"]["name"])
            for mode, bg_index, fg_index in (
                ("亮色", badge_spec["cols"]["light_bg"], badge_spec["cols"]["light_fg"]),
                ("暗色", badge_spec["cols"]["dark_bg"], badge_spec["cols"]["dark_fg"]),
            ):
                bg = cell_hex(cells, bg_index)
                fg = cell_hex(cells, fg_index)
                if bg is None or fg is None:
                    continue
                ratio = contrast_ratio(fg, bg)
                if ratio < badge_threshold:
                    problems.append(
                        "VS-C3 徽章 %s %s：%s / %s 对比度 %.2f:1 < %.1f:1"
                        % (label, mode, fg.upper(), bg.upper(), ratio, badge_threshold)
                    )

    if neutral_spec is not None:
        fg_tokens = []
        bg_tokens = []
        for cells in neutral_spec["rows_parsed"]:
            token = cell_token(cells, neutral_spec["cols"]["token"])
            if token.startswith("--vs-fg-"):
                fg_tokens.append(token)
            elif token.startswith("--vs-bg-"):
                bg_tokens.append(token)
        for fg_token in fg_tokens:
            for bg_token in bg_tokens:
                for mode, selector in (("亮色", LIGHT), ("暗色", DARK)):
                    fg = css.get(selector, {}).get(fg_token)
                    bg = css.get(selector, {}).get(bg_token)
                    if fg is None or bg is None:
                        continue
                    ratio = contrast_ratio(fg, bg)
                    if ratio < text_threshold:
                        problems.append(
                            "VS-C3 正文 %s %s：%s / %s 对比度 %.2f:1 < %.1f:1"
                            % (mode, fg_token, fg.upper(), bg.upper(), ratio, text_threshold)
                        )
    return problems


def main() -> int:
    verbose = "--verbose" in sys.argv[1:]

    for path in (SPEC, CSS):
        if not os.path.isfile(path):
            sys.stderr.write("找不到文件：%s\n" % path)
            return 2

    css = parse_css(CSS)
    for selector in (LIGHT, DARK):
        if selector not in css:
            sys.stderr.write("令牌文件里找不到 %s 块\n" % selector)
            return 2

    sections = parse_sections(read_text(SPEC))
    tables = []
    for spec in TABLES:
        lines = sections.get(spec["id"])
        if lines is None:
            sys.stderr.write("规范文档里找不到 §%s 小节\n" % spec["id"])
            return 2
        merged = dict(spec)
        merged["rows_parsed"] = table_rows(lines)
        tables.append(merged)

    thresholds = parse_thresholds(sections.get("3.8", []))
    if not thresholds:
        sys.stderr.write("规范文档里找不到 §3.8 对比度小节（或表里没有阈值）\n")
        return 2

    doc_tokens: set = set()
    c1 = check_c1(tables, css, doc_tokens)
    c2 = check_c2(tables, css)
    c3 = check_c3(tables, css, thresholds)

    print("=" * 72)
    print("控制台主题机检（VS-C1 ~ VS-C3）")
    print("=" * 72)
    for spec in tables:
        print("  §%s %-12s 登记 %d 行" % (spec["id"], spec["name"], len(spec["rows_parsed"])))
    print("  令牌文件亮色 %d 个 / 暗色 %d 个"
          % (len(css.get(LIGHT, {})), len(css.get(DARK, {}))))
    print("-" * 72)
    print("VS-C1 色板完整性：%d 处违约" % len(c1))
    for item in c1:
        print("  - %s" % item)
    print("VS-C2 色值唯一性（含 VS-09）：%d 处违约" % len(c2))
    for item in c2:
        print("  - %s" % item)
    print("VS-C3 对比度：%d 处违约" % len(c3))
    for item in c3:
        print("  - %s" % item)
    print("-" * 72)

    if verbose:
        print("逐对比度明细（正文前景 × 底色）：")
        for spec in tables:
            if spec["id"] != "3.1":
                continue
            for cells in spec["rows_parsed"]:
                token = cell_token(cells, spec["cols"]["token"])
                if not token.startswith("--vs-fg-"):
                    continue
                for selector, mode in ((LIGHT, "亮色"), (DARK, "暗色")):
                    value = css.get(selector, {}).get(token)
                    if value is None:
                        continue
                    row = []
                    for other in css.get(selector, {}):
                        if other.startswith("--vs-bg-"):
                            bg = css[selector][other]
                            row.append("%s %.2f" % (other, contrast_ratio(value, bg)))
                    print("  %-20s %s  %s" % (token, mode, "  ".join(row)))
        print("-" * 72)

    ok = not c1 and not c2 and not c3
    print("结论：%s" % ("PASS" if ok else "FAIL"))
    return 0 if ok else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception as exc:  # pragma: no cover
        sys.stderr.write("执行错误：%s\n" % exc)
        raise SystemExit(2)
