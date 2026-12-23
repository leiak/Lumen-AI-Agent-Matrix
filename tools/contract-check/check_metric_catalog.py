#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AgentVisor 平台指标目录一致性校验（MC-1 ~ MC-7）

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
