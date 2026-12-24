#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AgentVisor 平台指标目录一致性校验（MC-1 ~ MC-11）

**三方必须逐字一致**：

  1. `docs/contracts/openapi.yaml` 的 `getAgentMetrics` 枚举 —— **对外承诺**
     哪些指标名可查（契约面）；
  2. `docs/platform/observability.md` §4 / §4.1 —— 指标名、量纲类型、标签集
     （文档面）；
  3. `apps/api/src/domain/observability/metric-catalog.ts` —— 平台**实际**
     算什么、返回什么标签（实现面）。

为什么需要它：指标目录是**闭集**（O-08 / O-10）。闭集的坏处和好处是同一个：
它一旦漂移，**没有人会立刻发现**。多一个指标名，平台就多暴露一个没人审过的
数据面；少一个，前端就会拿到一个永远返回空的指标——而"永远为空"看起来
和"这个智能体确实没有调用"**一模一样**。

所以这里做**双向**比对：多一个、少一个、标签集变了、量纲变了，
任何一侧对不上都直接失败。

检查项：
  MC-1  代码指标目录 == openapi `getAgentMetrics` 枚举（双向）
  MC-2  代码指标目录 == observability §4 指标名（双向）
  MC-3  每个指标的标签集 == observability §4.1（双向，逐指标）
  MC-4  标签集里**没有**高基数标签（`FORBIDDEN_METRIC_LABELS` 命中 0 次）
  MC-5  代码量纲分类 == observability §4 的"类型"列
  MC-6  标签的**全局并集**两侧一致（防止新标签只加进某一个指标）
  MC-7  `step_sec` 的下界与缺省值：openapi == 控制器常量

## 告警能力目录（MC-8 ~ MC-11）

`MC-8 ~ MC-11` 是**另一套闭集**——告警能力名与它的 PromQL 语义
（ADR-0018 决策 4）。它同样必须**三方逐字一致**：

  1. `packages/alert/src/domain/alert-capability.ts` 的 `ALERT_CAPABILITIES`
     —— **代码真源**（`apps/api` 与 `apps/worker-alert` 共用同一张表，
     ADR-0018 决策 14；两份实现等于两个口径）；
  2. `docs/platform/alert-rules.md` §4 —— **文档真源**；
  3. `docs/data/database-ddl.sql` 的 `alert_rules.metric` CHECK 约束 ——
     **数据库真源**（R-12：非法值在数据库层就被拒绝）。

这三条比对**不能省**：能力名漂了，规则还能建（DDL 会拒，但错误信息对用户
毫无意义）；模板漂了，告警**照样能建、照样能跑**，只是跑的是**另一套语义**——
而"阈值没被触发"和"阈值被触发了但算错了"从告警记录上看**完全一样**。
所以模板、单位、窗口都要**逐字**比，不是"看个大概"。

检查项：
  MC-8  告警能力名闭集三方一致（代码 / 文档 §4 / DDL CHECK 约束）
  MC-9  每个能力的 PromQL 模板与文档 §4 **逐字**一致
  MC-10 每个能力的默认窗口与文档 §4 **逐字**一致（`300s` == `300`）
  MC-11 每个能力的单位与聚合方式与文档 §4 **逐字**一致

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
CATALOG_TS = os.path.join(
    ROOT, "apps", "api", "src", "domain", "observability", "metric-catalog.ts"
)
CONTROLLER_TS = os.path.join(
    ROOT, "apps", "api", "src", "metric-query", "metric-query.controller.ts"
)
OPENAPI = os.path.join(ROOT, "docs", "contracts", "openapi.yaml")
OBSERVABILITY = os.path.join(ROOT, "docs", "platform", "observability.md")
ALERT_CAPABILITY_TS = os.path.join(
    ROOT, "packages", "alert", "src", "domain", "alert-capability.ts"
)
ALERT_RULES_DOC = os.path.join(ROOT, "docs", "platform", "alert-rules.md")
DDL = os.path.join(ROOT, "docs", "data", "database-ddl.sql")

METRICS_PATH = "/v1/projects/{project_id}/agents/{agent_id}/metrics"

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


def _block(text: str, marker: str) -> str:
    """取 `export const <marker> ... = { ... };` 的花括号内容。"""
    start = text.index(marker)
    open_at = text.index("{", text.index("=", start))
    depth = 0
    for index in range(open_at, len(text)):
        if text[index] == "{":
            depth += 1
        elif text[index] == "}":
            depth -= 1
            if depth == 0:
                return text[open_at + 1 : index]
    raise ValueError("未找到 %s 的闭合花括号" % marker)


def _array(text: str, marker: str) -> list[str]:
    """取 `export const <marker> ... = [ ... ];` 的字符串数组。"""
    start = text.index(marker)
    open_at = text.index("[", text.index("=", start))
    depth = 0
    for index in range(open_at, len(text)):
        if text[index] == "[":
            depth += 1
        elif text[index] == "]":
            depth -= 1
            if depth == 0:
                return re.findall(r'"([^"]+)"', text[open_at + 1 : index])
    raise ValueError("未找到 %s 的闭合方括号" % marker)


def code_metrics() -> list[str]:
    return _array(read(CATALOG_TS), "export const PLATFORM_METRICS")


def code_label_sets() -> dict[str, list[str]]:
    block = _block(read(CATALOG_TS), "export const METRIC_LABEL_SETS")
    out: dict[str, list[str]] = {}
    for key, body in re.findall(r"(\w+)\s*:\s*\[(.*?)\]", block, re.S):
        out[key] = re.findall(r'"([^"]+)"', body)
    return out


def code_value_kinds() -> dict[str, str]:
    block = _block(read(CATALOG_TS), "export const METRIC_VALUE_KINDS")
    return dict(re.findall(r"(\w+)\s*:\s*\"([a-z]+)\"", block))


def code_forbidden_labels() -> list[str]:
    return _array(read(CATALOG_TS), "export const FORBIDDEN_METRIC_LABELS")


def openapi_metric_enum() -> list[str]:
    doc = yaml.safe_load(read(OPENAPI))
    operation = doc["paths"][METRICS_PATH]["get"]
    for param in operation["parameters"]:
        if param.get("name") == "metric":
            return [str(item) for item in param["schema"]["enum"]]
    raise ValueError("openapi 的 getAgentMetrics 没有 metric 参数")


def openapi_step_sec() -> tuple[object, object]:
    doc = yaml.safe_load(read(OPENAPI))
    operation = doc["paths"][METRICS_PATH]["get"]
    for param in operation["parameters"]:
        if param.get("name") == "step_sec":
            schema = param["schema"]
            return schema.get("minimum"), schema.get("default")
    raise ValueError("openapi 的 getAgentMetrics 没有 step_sec 参数")


def _section(text: str, begin: str, end: str) -> str:
    start = text.index(begin)
    stop = text.index(end, start + len(begin))
    return text[start:stop]


def doc_metrics() -> tuple[list[str], dict[str, str]]:
    """§4 的指标名与量纲类型。"""
    section = _section(read(OBSERVABILITY), "## 4. 平台指标目录", "### 4.1")
    names: list[str] = []
    kinds: dict[str, str] = {}
    for name, kind in re.findall(
        r"^\|\s*`([a-z_]+)`\s*\|\s*(counter|histogram|gauge)\s*\|", section, re.M
    ):
        names.append(name)
        kinds[name] = kind
    return names, kinds


def doc_label_sets() -> dict[str, list[str]]:
    """§4.1 的每个指标的标签集。"""
    text = read(OBSERVABILITY)
    start = text.index("### 4.1")
    stop = text.index("\n## ", start)
    section = text[start:stop]
    out: dict[str, list[str]] = {}
    for line in section.split("\n"):
        match = re.match(r"^\|\s*`([a-z_]+)`\s*\|(.*?)\|\s*$", line)
        if match is None:
            continue
        metric, cell = match.groups()
        labels = re.findall(r"`([a-z_]+)`", cell)
        if labels:
            out[metric] = labels
    return out


def controller_step_constants() -> tuple[int, int]:
    text = read(CONTROLLER_TS)
    minimum = re.search(r"const MIN_STEP_SEC\s*=\s*(\d+)", text)
    default = re.search(r"const DEFAULT_STEP_SEC\s*=\s*(\d+)", text)
    if minimum is None or default is None:
        raise ValueError("控制器里找不到 MIN_STEP_SEC / DEFAULT_STEP_SEC 常量")
    return int(minimum.group(1)), int(default.group(1))


# ---------------------------------------------------------------------------
# 告警能力目录（MC-8 ~ MC-11）
#
# 这一段解析的是 **TypeScript 源码**而不是 JSON——能力表是给人读的
# 对象字面量，模板还是**字符串拼接**的（长 PromQL 拆成两行更好读）。
# 解析器必须认得这两种写法，否则门禁会因为"格式变了"而误报。
# ---------------------------------------------------------------------------

_TS_ESCAPES = {"n": "\n", "t": "\t", "r": "\r", "\\": "\\", "'": "'", '"': '"', "`": "`"}


def _ts_literal(text: str, index: int) -> tuple[str, int]:
    """从 `index` 处读一个 TS 字符串字面量，返回 (内容, 结束位置)。"""
    quote = text[index]
    out: list[str] = []
    i = index + 1
    while i < len(text):
        ch = text[i]
        if ch == "\\":
            nxt = text[i + 1] if i + 1 < len(text) else ""
            out.append(_TS_ESCAPES.get(nxt, nxt))
            i += 2
            continue
        if ch == quote:
            return "".join(out), i + 1
        out.append(ch)
        i += 1
    raise ValueError("字符串字面量没有闭合")


def _ts_object_entries(block: str) -> list[tuple[str, str]]:
    """扫描 `block`，返回顶层 `key: { ... }` 的 (key, 花括号内正文)。"""
    entries: list[tuple[str, str]] = []
    i = 0
    n = len(block)
    while i < n:
        ch = block[i]
        if ch in "\"'`":
            _, i = _ts_literal(block, i)
            continue
        if ch == "{":
            head = block[:i]
            match = re.search(r"([A-Za-z_]\w*)\s*:\s*$", head)
            if match is None:
                raise ValueError("找不到对象字面量的键")
            depth = 0
            start = i
            while i < n:
                cur = block[i]
                if cur in "\"'`":
                    _, i = _ts_literal(block, i)
                    continue
                if cur == "{":
                    depth += 1
                elif cur == "}":
                    depth -= 1
                    if depth == 0:
                        break
                i += 1
            entries.append((match.group(1), block[start + 1 : i]))
            i += 1
            continue
        i += 1
    return entries


_STRING_RE = r"""(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')"""


def _unquote(literal: str) -> str:
    return _ts_literal(literal, 0)[0]


def code_alert_capabilities() -> dict[str, dict[str, object]]:
    """解析 `ALERT_CAPABILITIES` 字面量。"""
    text = read(ALERT_CAPABILITY_TS)
    block = _block(text, "export const ALERT_CAPABILITIES")
    out: dict[str, dict[str, object]] = {}
    for name, body in _ts_object_entries(block):
        metric = re.search(r"metric:\s*(%s)" % _STRING_RE, body)
        template = re.search(
            r"template:\s*((?:%s)(?:\s*\+\s*(?:%s))*)" % (_STRING_RE, _STRING_RE), body
        )
        window = re.search(r"defaultWindowSec:\s*(\d+)", body)
        aggregation = re.search(r"aggregation:\s*(%s)" % _STRING_RE, body)
        unit = re.search(r"unit:\s*(%s)" % _STRING_RE, body)
        if None in (metric, template, window, aggregation, unit):
            raise ValueError("告警能力 %s 的字段解析不完整" % name)
        literals = re.findall(_STRING_RE, template.group(1))
        out[name] = {
            "metric": _unquote(metric.group(1)),
            "template": "".join(_unquote(item) for item in literals),
            "default_window_sec": int(window.group(1)),
            "aggregation": _unquote(aggregation.group(1)),
            "unit": _unquote(unit.group(1)),
        }
    return out


def code_alert_metric_names() -> list[str]:
    return _array(read(ALERT_CAPABILITY_TS), "export const ALERT_METRICS")


def _split_md_row(line: str) -> list[str]:
    """按**未转义**的 `|` 切分 markdown 表格行。"""
    cells: list[str] = []
    cur: list[str] = []
    i = 0
    n = len(line)
    while i < n:
        ch = line[i]
        if ch == "\\" and i + 1 < n and line[i + 1] == "|":
            cur.append("|")
            i += 2
            continue
        if ch == "|":
            cells.append("".join(cur))
            cur = []
            i += 1
            continue
        cur.append(ch)
        i += 1
    cells.append("".join(cur))
    return cells


def doc_alert_capabilities() -> dict[str, dict[str, object]]:
    """解析 `docs/platform/alert-rules.md` §4 的对照表。"""
    text = read(ALERT_RULES_DOC)
    start = text.index("## 4. 平台能力名")
    stop = text.index("\n## ", start + 10)
    section = text[start:stop]
    out: dict[str, dict[str, object]] = {}
    for line in section.split("\n"):
        if not line.lstrip().startswith("|"):
            continue
        cells = [cell.strip() for cell in _split_md_row(line.strip())]
        if len(cells) < 6:
            continue
        name = cells[1].strip("`").strip()
        if not re.fullmatch(r"[a-z][a-z0-9_]*", name):
            continue
        promql = cells[2]
        if promql.startswith("`") and promql.endswith("`"):
            promql = promql[1:-1]
        window = cells[3].strip()
        window_match = re.fullmatch(r"(\d+)\s*s", window)
        if window_match is None:
            raise ValueError("告警能力 %s 的默认窗口写法不认得：%s" % (name, window))
        out[name] = {
            "template": promql,
            "default_window_sec": int(window_match.group(1)),
            "aggregation": cells[4],
            "unit": cells[5],
        }
    return out


def ddl_alert_metric_names() -> list[str]:
    """解析 `alert_rules.metric` 的 CHECK 约束闭集。"""
    text = read(DDL)
    match = re.search(r"CHECK\s*\(\s*metric IN \((.*?)\)\)", text, re.S)
    if match is None:
        raise ValueError("DDL 里找不到 alert_rules.metric 的 CHECK 约束")
    return re.findall(r"'([^']+)'", match.group(1))


def _diff(left: list[str], right: list[str]) -> str:
    only_left = sorted(set(left) - set(right))
    only_right = sorted(set(right) - set(left))
    parts = []
    if only_left:
        parts.append("多出：%s" % "、".join(only_left))
    if only_right:
        parts.append("缺少：%s" % "、".join(only_right))
    return "；".join(parts) if parts else "（顺序不同但集合一致）"


def main() -> int:
    code_metrics_list = code_metrics()
    code_labels = code_label_sets()
    code_kinds = code_value_kinds()
    forbidden = code_forbidden_labels()

    api_metrics = openapi_metric_enum()
    doc_metrics_list, doc_kinds = doc_metrics()
    doc_labels = doc_label_sets()

    print("=" * 72)
    print("平台指标目录一致性校验")
    print("=" * 72)
    print("代码指标目录：%d 个" % len(code_metrics_list))
    print("openapi 枚举：%d 个" % len(api_metrics))
    print("observability §4：%d 个" % len(doc_metrics_list))
    print("高基数黑名单：%d 项" % len(forbidden))

    # ---------------------------------------------------------- MC-1
    check(
        "MC-1",
        set(code_metrics_list) == set(api_metrics),
        "代码指标目录与 openapi `getAgentMetrics` 枚举不一致：%s"
        % _diff(code_metrics_list, api_metrics),
    )
    check(
        "MC-1",
        len(code_metrics_list) == len(set(code_metrics_list)),
        "代码指标目录里有重复项：%s" % code_metrics_list,
    )

    # ---------------------------------------------------------- MC-2
    check(
        "MC-2",
        set(code_metrics_list) == set(doc_metrics_list),
        "代码指标目录与 observability §4 不一致：%s" % _diff(code_metrics_list, doc_metrics_list),
    )

    # ---------------------------------------------------------- MC-3
    for metric in sorted(set(code_metrics_list) | set(doc_labels)):
        code_set = set(code_labels.get(metric, []))
        doc_set = set(doc_labels.get(metric, []))
        check(
            "MC-3",
            code_set == doc_set and code_set,
            "指标 %s 的标签集与 observability §4.1 不一致：%s"
            % (metric, _diff(sorted(code_set), sorted(doc_set))),
        )

    # ---------------------------------------------------------- MC-4
    for metric in sorted(code_labels):
        hits = sorted(set(code_labels[metric]) & set(forbidden))
        check(
            "MC-4",
            not hits,
            "指标 %s 的标签集里出现高基数标签：%s（M3-2 / O-11）" % (metric, "、".join(hits)),
        )

    # ---------------------------------------------------------- MC-5
    for metric in sorted(set(code_kinds) | set(doc_kinds)):
        check(
            "MC-5",
            code_kinds.get(metric) == doc_kinds.get(metric),
            "指标 %s 的量纲类型不一致：代码=%s，文档=%s"
            % (metric, code_kinds.get(metric), doc_kinds.get(metric)),
        )

    # ---------------------------------------------------------- MC-6
    code_union = set()
    for labels in code_labels.values():
        code_union |= set(labels)
    doc_union = set()
    for labels in doc_labels.values():
        doc_union |= set(labels)
    check(
        "MC-6",
        code_union == doc_union,
        "标签的全局并集两侧不一致：%s" % _diff(sorted(code_union), sorted(doc_union)),
    )

    # ---------------------------------------------------------- MC-7
    api_minimum, api_default = openapi_step_sec()
    code_minimum, code_default = controller_step_constants()
    check(
        "MC-7",
        api_minimum == code_minimum,
        "step_sec 下界不一致：openapi=%s，控制器=%s" % (api_minimum, code_minimum),
    )
    check(
        "MC-7",
        api_default == code_default,
        "step_sec 缺省值不一致：openapi=%s，控制器=%s" % (api_default, code_default),
    )

    # ---------------------------------------------------------- MC-8 ~ MC-11
    # 告警能力目录：代码 / 文档 §4 / DDL CHECK 约束三方逐字一致。
    code_alerts = code_alert_capabilities()
    code_alert_names = code_alert_metric_names()
    doc_alerts = doc_alert_capabilities()
    ddl_names = ddl_alert_metric_names()

    print("-" * 72)
    print("告警能力目录")
    print("代码能力表：%d 个" % len(code_alerts))
    print("告警规则 §4：%d 个" % len(doc_alerts))
    print("DDL CHECK 约束：%d 个" % len(ddl_names))

    check(
        "MC-8",
        set(code_alert_names) == set(doc_alerts.keys()),
        "代码告警能力名与告警规则 §4 不一致：%s"
        % _diff(code_alert_names, sorted(doc_alerts.keys())),
    )
    check(
        "MC-8",
        set(code_alert_names) == set(ddl_names),
        "代码告警能力名与 DDL 的 alert_rules.metric CHECK 约束不一致：%s"
        % _diff(code_alert_names, ddl_names),
    )
    check(
        "MC-8",
        set(doc_alerts.keys()) == set(ddl_names),
        "告警规则 §4 与 DDL 的 alert_rules.metric CHECK 约束不一致：%s"
        % _diff(sorted(doc_alerts.keys()), ddl_names),
    )
    check(
        "MC-8",
        len(code_alert_names) == len(set(code_alert_names)),
        "代码告警能力名里有重复项：%s" % code_alert_names,
    )
    check(
        "MC-8",
        set(code_alerts.keys()) == set(code_alert_names),
        "ALERT_METRICS 闭集与 ALERT_CAPABILITIES 的键不一致：%s"
        % _diff(code_alert_names, sorted(code_alerts.keys())),
    )

    for name in sorted(set(code_alerts) | set(doc_alerts)):
        code_cap = code_alerts.get(name)
        doc_cap = doc_alerts.get(name)
        if code_cap is None or doc_cap is None:
            continue
        check(
            "MC-9",
            code_cap["template"] == doc_cap["template"],
            "告警能力 %s 的 PromQL 模板与告警规则 §4 不一致：\n      代码：%s\n      文档：%s"
            % (name, code_cap["template"], doc_cap["template"]),
        )
        check(
            "MC-10",
            code_cap["default_window_sec"] == doc_cap["default_window_sec"],
            "告警能力 %s 的默认窗口与告警规则 §4 不一致：代码=%s，文档=%s"
            % (name, code_cap["default_window_sec"], doc_cap["default_window_sec"]),
        )
        check(
            "MC-11",
            code_cap["unit"] == doc_cap["unit"],
            "告警能力 %s 的单位与告警规则 §4 不一致：代码=%s，文档=%s"
            % (name, code_cap["unit"], doc_cap["unit"]),
        )
        check(
            "MC-11",
            code_cap["aggregation"] == doc_cap["aggregation"],
            "告警能力 %s 的聚合方式与告警规则 §4 不一致：代码=%s，文档=%s"
            % (name, code_cap["aggregation"], doc_cap["aggregation"]),
        )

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
