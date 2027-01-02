#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AgentVisor k6 压测脚本静态自检（KT-1 ~ KT-8）

把 `capacity/k6-agentvisor.js`（**可执行产物**）与
`docs/engineering/capacity-testing.md` §6（场景骨架）/ §7（性能基线表）
以及 `docs/contracts/openapi.yaml`（被调端点）三方对账：

  KT-1  文档 §6.2 的场景表 == 脚本里实际定义的场景（逐项一致，无多无少）
  KT-2  文档 §6.1 的 `K6_SCENARIO` 取值 == 脚本里实际能被选中的场景（双向）
  KT-3  脚本的阈值 == 文档 §7 性能基线表（只比两边都有的分位数）
  KT-4  稳态场景必须用 `constant-arrival-rate`（`ramping-vus` 不是稳态）
  KT-5  多租户能力**真的接上了请求**（不是只加了个环境变量）
  KT-6  脚本不得声称依赖"尚未实现"的端点（过时的注释会误导运行者）
  KT-7  每个场景都有对应的 `exec` 函数（拼错的函数名会让 k6 启动即失败）
  KT-8  脚本调用的每个端点在 openapi.yaml 里都存在，且方法对得上

为什么需要它：

  这一门禁是为了钉死三类**已经真实发生过的**漂移：

  ① **文档写了脚本里没有的场景**。`steady_read` / `register_burst` 曾在 §6.1
     写成一等公民，脚本里却没有——照着文档配 `K6_SCENARIO` 会得到
     "跑了一个空场景、还显示成功"的假绿。
  ② **阈值与基线表各说各话**。脚本的 `m1_read` 阈值曾是 p99 < 300 ms，
     文档 §7 写的是 p99 < 100 ms——红线按哪边算，取决于你刚好打开的是哪个文件。
  ③ **端点路径写错**。脚本拼一个 openapi 里不存在的路径，k6 不会报错，
     只会安静地记一堆 404，而错误率阈值又恰好宽到能放过它。

退出码：0 = 全部通过；1 = 有失败项
"""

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
SCRIPT = os.path.join(ROOT, "capacity", "k6-agentvisor.js")
CAPACITY_DOC = os.path.join(ROOT, "docs", "engineering", "capacity-testing.md")
OPENAPI = os.path.join(ROOT, "docs", "contracts", "openapi.yaml")

FAILURES = []
CHECKS = 0


def check(rule, ok, msg):
    global CHECKS
    CHECKS += 1
    if not ok:
        FAILURES.append("[%s] %s" % (rule, msg))
    return ok


def read(path):
    with open(path, encoding="utf-8") as handle:
        return handle.read()


# --------------------------------------------------------------------- 解析


def script_scenarios(text):
    """脚本里 `scenarios.<name> = { ... }` 的场景名集合。"""
    return set(re.findall(r"scenarios\.([A-Za-z0-9_]+)\s*=\s*\{", text))


def script_selectors(text):
    """脚本里能被 `K6_SCENARIO` 选中的取值集合。"""
    return set(re.findall(r"SCENARIO\s*===\s*\"([A-Za-z0-9_]+)\"", text))


def script_scenario_blocks(text):
    """场景名 -> 场景定义块（花括号配平）。"""
    blocks = {}
    for match in re.finditer(r"scenarios\.([A-Za-z0-9_]+)\s*=\s*\{", text):
        name = match.group(1)
        depth = 0
        start = match.end() - 1
        for index in range(start, len(text)):
            if text[index] == "{":
                depth += 1
            elif text[index] == "}":
                depth -= 1
                if depth == 0:
                    blocks[name] = text[start : index + 1]
                    break
    return blocks


def script_thresholds(text):
    """`thresholds: { ... }` 里的每个键 -> 阈值表达式列表。"""
    start = text.find("thresholds:")
    if start < 0:
        return {}
    depth = 0
    begin = text.find("{", start)
    end = -1
    for index in range(begin, len(text)):
        if text[index] == "{":
            depth += 1
        elif text[index] == "}":
            depth -= 1
            if depth == 0:
                end = index
                break
    if end < 0:
        return {}
    block = text[begin : end + 1]
    result = {}
    for match in re.finditer(r'"([^"]+)"\s*:\s*\[([^\]]*)\]|([A-Za-z0-9_]+)\s*:\s*\[([^\]]*)\]', block):
        key = match.group(1) or match.group(3)
        body = match.group(2) if match.group(1) else match.group(4)
        result[key] = [item.strip().strip('"') for item in body.split(",") if item.strip()]
    return result


def parse_threshold_expr(expr):
    """`p(99)<500` -> ("p(99)", 500.0)；`rate<0.001` -> ("rate", 0.001)。"""
    match = re.match(r"^(p\(\d+\)|rate|count|avg|min|max)\s*<\s*([0-9.]+)$", expr.strip())
    if not match:
        return None
    return match.group(1), float(match.group(2))


def doc_section(text, start_marker, end_marker):
    start = text.find(start_marker)
    if start < 0:
        return ""
    end = text.find(end_marker, start)
    if end < 0:
        return text[start:]
    return text[start:end]


def doc_table_rows(section):
    """把 markdown 表格拆成 (cells) 列表。"""
    rows = []
    for line in section.splitlines():
        stripped = line.strip()
        if not stripped.startswith("|"):
            continue
        cells = [cell.strip() for cell in stripped.strip("|").split("|")]
        rows.append(cells)
    return rows


def cell_code_tokens(cell):
    """取单元格里的反引号内容（`` `x` ``）。"""
    return re.findall(r"`([^`]+)`", cell)


def parse_latency(cell):
    """从 `< 80 ms` / `**< 500 ms**` 里取出毫秒数。"""
    cleaned = cell.replace("*", "").replace("`", "")
    match = re.search(r"<\s*([0-9.]+)\s*ms", cleaned)
    return float(match.group(1)) if match else None


def parse_rate(cell):
    """从 `< 0.5%` / `≤ ±2%` 里取出百分比数值。"""
    cleaned = cell.replace("*", "").replace("`", "")
    match = re.search(r"([0-9.]+)\s*%", cleaned)
    return float(match.group(1)) / 100.0 if match else None


# --------------------------------------------------------------------- 映射

# 文档 §7 的行首关键字 -> 脚本里对应的阈值键。
#
# 同一行可能同时有"时延"与"错误率"两个口径，所以用 (关键字, 阈值键) 二元组定位。
# 映射关系写死在这里，是**故意的**：它是"第三条腿"——
# 文档改了要改这里，脚本改了要改这里，两边对不上时门禁立刻红。
THRESHOLD_MAP = (
    ("稳态读", "visor_steady_read_duration", "latency"),
    ("稳态读", "visor_steady_read_errors", "error"),
    ("稳态调用", "visor_steady_invoke_duration", "latency"),
    ("稳态调用", "visor_steady_invoke_errors", "error"),
    ("注册链路端到端", "http_req_duration{scenario:m1_register}", "latency"),
    ("注册链路端到端", "visor_register_errors", "error"),
    ("Manifest 校验（端到端口径）", "http_req_duration{scenario:m1_manifest}", "latency"),
    ("Manifest 校验（端到端口径）", "visor_manifest_errors", "error"),
    ("智能体目录读（列表", "http_req_duration{scenario:m1_read}", "latency"),
    ("智能体目录读（列表", "visor_read_errors", "error"),
    ("智能体目录读（详情", "http_req_duration{scenario:m1_read}", "latency"),
    # M2-2 平台路由开销（C-152 / OI-11）：脚本的 `visor_route_overhead_ms`
    # 与 §7「平台路由开销」行的 p99 上限（50 ms）必须一致。
    ("平台路由开销", "visor_route_overhead_ms", "latency"),
    ("平台路由开销", "visor_route_overhead_errors", "error"),
)

# 脚本调用的端点：(方法, openapi 路径, 脚本里必须出现的字面量片段)
SCRIPT_ENDPOINTS = (
    ("post", "/v1/projects/{project_id}/agents/register", "/agents/register"),
    ("post", "/v1/projects/{project_id}/agents/register", "dry_run: true"),
    ("get", "/v1/projects/{project_id}/agents", "/agents?page=1&page_size=20"),
    ("get", "/v1/projects/{project_id}/agents/{agent_id}", '"/agents/" + tenant.agent_id'),
    ("post", "/v1/projects/{project_id}/agents/{agent_id}/invoke", '"/agents/" + tenant.agent_id + "/invoke"'),
    ("get", "/v1/projects/{project_id}/calls", "/calls?agent_id="),
)


def main():
    script = read(SCRIPT)
    doc = read(CAPACITY_DOC)

    # ----------------------------------------------------------- KT-1 场景表
    section62 = doc_section(doc, "### 6.2 脚本", "### 6.3 ")
    doc_scenarios = set()
    for cells in doc_table_rows(section62):
        if not cells:
            continue
        tokens = cell_code_tokens(cells[0])
        if len(tokens) == 1 and re.match(r"^[a-z][a-z0-9_]*$", tokens[0]):
            doc_scenarios.add(tokens[0])
    script_scen = script_scenarios(script)
    check(
        "KT-1",
        doc_scenarios == script_scen,
        "§6.2 场景表与脚本场景集合不一致：文档独有=%s，脚本独有=%s"
        % (sorted(doc_scenarios - script_scen), sorted(script_scen - doc_scenarios)),
    )

    # ----------------------------------------------------------- KT-2 取值表
    section61 = doc_section(doc, "### 6.1 运行参数", "### 6.2 ")
    doc_selectors = set()
    for cells in doc_table_rows(section61):
        if not cells or not cells[0].startswith("`K6_SCENARIO`"):
            continue
        doc_selectors = set(cell_code_tokens(cells[1]))
    script_sel = script_selectors(script)
    check(
        "KT-2",
        bool(doc_selectors),
        "§6.1 的 `K6_SCENARIO` 行没解析出取值",
    )
    check(
        "KT-2",
        doc_selectors == script_sel,
        "§6.1 的 `K6_SCENARIO` 取值与脚本可选取值不一致：文档独有=%s，脚本独有=%s"
        % (sorted(doc_selectors - script_sel), sorted(script_sel - doc_selectors)),
    )
    check(
        "KT-2",
        script_scen <= script_sel,
        "脚本里的场景没被 `K6_SCENARIO` 覆盖（选不到）：%s" % sorted(script_scen - script_sel),
    )

    # ----------------------------------------------------------- KT-3 阈值
    thresholds = script_thresholds(script)
    section7 = doc_section(doc, "## 7. 性能基线表", "### 7.1 ")
    baseline_rows = {}
    for cells in doc_table_rows(section7):
        if len(cells) < 6:
            continue
        name = cells[0].replace("*", "").replace("`", "").strip()
        if not name or name in ("场景",):
            continue
        baseline_rows[name] = cells
    for keyword, key, kind in THRESHOLD_MAP:
        matched = [name for name in baseline_rows if keyword in name]
        if not check("KT-3", bool(matched), "§7 基线表里找不到含「%s」的行" % keyword):
            continue
        expressions = thresholds.get(key)
        if not check("KT-3", expressions is not None, "脚本里没有阈值键 %s" % key):
            continue
        parsed = {}
        for expr in expressions:
            item = parse_threshold_expr(expr)
            if item:
                parsed[item[0]] = item[1]
        for name in matched:
            cells = baseline_rows[name]
            if kind == "latency":
                # 分位：p50 / p95 / p99，**只比两边都有的**
                doc_values = {
                    "p(50)": parse_latency(cells[2]),
                    "p(95)": parse_latency(cells[3]),
                    "p(99)": parse_latency(cells[4]),
                }
                for percentile, doc_value in doc_values.items():
                    if doc_value is None or percentile not in parsed:
                        continue
                    check(
                        "KT-3",
                        parsed[percentile] == doc_value,
                        "阈值不一致：§7「%s」的 %s 上限是 %s ms，脚本 %s 写的是 %s"
                        % (name, percentile, doc_value, key, parsed[percentile]),
                    )
            else:
                doc_value = parse_rate(cells[5])
                if doc_value is None or "rate" not in parsed:
                    continue
                check(
                    "KT-3",
                    abs(parsed["rate"] - doc_value) < 1e-12,
                    "阈值不一致：§7「%s」的错误率上限是 %s，脚本 %s 写的是 %s"
                    % (name, doc_value, key, parsed["rate"]),
                )

    # ----------------------------------------------------------- KT-4 executor
    blocks = script_scenario_blocks(script)
    for name, block in sorted(blocks.items()):
        if not name.startswith("steady_"):
            continue
        executor = re.search(r'executor:\s*"([^"]+)"', block)
        check(
            "KT-4",
            executor is not None and executor.group(1) == "constant-arrival-rate",
            "稳态场景 %s 的 executor 是 %s，必须是 constant-arrival-rate"
            % (name, executor.group(1) if executor else "未声明"),
        )

    # ----------------------------------------------------------- KT-5 多租户
    check("KT-5", "K6_TENANTS" in script, "脚本里没有 `K6_TENANTS`（多租户数据集入口）")
    check("KT-5", "K6_TENANTS_FILE" in script, "脚本里没有 `K6_TENANTS_FILE`")
    check("KT-5", "function resolveTenants(" in script, "脚本里没有租户数据集解析函数")
    check("KT-5", "function tenantAt(" in script, "脚本里没有租户轮转函数")
    # 轮转必须真的被场景函数用上（而不是只定义不用）
    tenant_uses = len(re.findall(r"tenantAt\(currentIter\(\)\)", script))
    check("KT-5", tenant_uses >= 3, "只有 %d 处场景用了租户轮转（至少 3 处）" % tenant_uses)
    # 请求必须带**租户自己的**令牌
    check(
        "KT-5",
        len(re.findall(r"commonHeaders\([^)]*tenant\.token", script)) >= 3,
        "请求没有普遍使用租户自己的令牌（commonHeaders 未传 tenant.token）",
    )

    # ----------------------------------------------------------- KT-6 过时注释
    for stale in ("尚未实现", "未落地", "端点未落地"):
        check(
            "KT-6",
            stale not in script,
            "脚本里仍写着「%s」——端点早已落地，这种注释会误导运行者" % stale,
        )

    # ----------------------------------------------------------- KT-7 exec 函数
    for match in re.finditer(r'exec:\s*"([A-Za-z0-9_]+)"', script):
        func = match.group(1)
        check(
            "KT-7",
            re.search(r"export\s+function\s+%s\s*\(" % re.escape(func), script) is not None,
            "场景引用了 exec=%s，但脚本里没有 export function %s" % (func, func),
        )

    # ----------------------------------------------------------- KT-8 端点
    with open(OPENAPI, encoding="utf-8") as handle:
        spec = yaml.safe_load(handle)
    paths = spec.get("paths") or {}
    for method, path, fragment in SCRIPT_ENDPOINTS:
        entry = paths.get(path)
        if not check("KT-8", entry is not None, "openapi.yaml 里没有路径 %s" % path):
            continue
        check(
            "KT-8",
            method in entry,
            "openapi.yaml 的 %s 没有 %s 方法" % (path, method.upper()),
        )
        check(
            "KT-8",
            fragment in script,
            "脚本里找不到 %s 对应的字面量片段：%s" % (path, fragment),
        )

    # ----------------------------------------------------------- 汇总
    if FAILURES:
        print("k6 脚本静态自检：%d 项失败（检查 %d 项）" % (len(FAILURES), CHECKS))
        for item in FAILURES:
            print("  FAIL  " + item)
        return 1
    print("k6 脚本静态自检：通过 %d 项检查" % CHECKS)
    print("  场景 %d 个：%s" % (len(script_scen), "、".join(sorted(script_scen))))
    print("  阈值键 %d 个，与 §7 性能基线表逐条一致" % len(thresholds))
    print("  多租户数据集已接上请求；稳态场景用 constant-arrival-rate")
    return 0


if __name__ == "__main__":
    sys.exit(main())
