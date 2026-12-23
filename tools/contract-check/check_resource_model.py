#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AgentVisor 资源模型一致性校验（RM-1 ~ RM-6）

从 docs/engineering/deployment-topology.md 的三张表**重新计算**资源账，
并与文档中写下的数字逐项比对：

  §3.1  逐组件规格（每 Pod 的 requests / limits）
  §7    HPA 表（min / max）
  §10.1 按组件族的 requests / limits 汇总
  §10.3 配额、节点数推导与 HPA 满配包络

为什么需要它：资源数字此前只以散文形式存在，§10.3 曾出现
"10 台节点可分配 67 核，满足 68.8 核需求"这种**自身即矛盾**的断言，
且 ResourceQuota 只按基线设置、会在 HPA 扩容时被静默拒绝。
散文数字不会自己报警，只有把它变成可重算的账才拦得住下一次漂移。

退出码：0 = 全部通过；1 = 有失败项
"""

import os
import re
import sys

# 输出编码：Windows 默认 GBK，控制台/管道下无法编码 "−"/"↔"/U+9FFF 等字符。
# 强制 UTF-8，避免 CI 采集日志时因 UnicodeEncodeError 中断脚本。
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # pragma: no cover - 旧版本 Python 不支持 reconfigure
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DOC = os.path.join(ROOT, "docs", "engineering", "deployment-topology.md")

FAILURES = []
CHECKS = 0


def fail(rule, msg):
    FAILURES.append("[%s] %s" % (rule, msg))


def check(rule, ok, msg):
    global CHECKS
    CHECKS += 1
    if not ok:
        fail(rule, msg)
    return ok


# ----------------------------------------------------------------- 单位解析
def cpu_to_millicores(text):
    """'2000m' -> 2000 ; '1' -> 1000 ; '41.8 核' -> 41800"""
    text = text.strip().strip("`").replace("*", "").strip()
    if text.endswith("核"):
        return float(text[:-1].strip()) * 1000
    if text.endswith("m"):
        return float(text[:-1])
    return float(text) * 1000


def mem_to_gib(text):
    """'1Gi' -> 1.0 ; '512Mi' -> 0.5 ; '23.4 GiB' -> 23.4"""
    text = text.strip().strip("`").replace("*", "").strip()
    m = re.match(r"^([0-9.]+)\s*GiB$", text)
    if m:
        return float(m.group(1))
    m = re.match(r"^([0-9.]+)\s*(Gi|Mi|G|M|Ki|K)?$", text)
    if not m:
        raise ValueError("无法解析内存规格: %r" % text)
    val = float(m.group(1))
    unit = m.group(2) or "G"
    factor = {"Gi": 1.0, "Mi": 1.0 / 1024, "G": 1.0, "Ki": 1.0 / (1024 * 1024),
              "K": 1.0 / (1024 * 1024)}[unit]
    return val * factor


def norm_key(name):
    """'agentvisor-worker-health` / `-alert` / `-outbox` / `-task`' -> 'agentvisor-worker-health'"""
    name = name.replace("`", "")
    name = re.sub(r"[（(].*", "", name).strip()
    return name.split("/")[0].strip()


def find_marker(text, marker):
    """按**单元格**定位表格标记。

    标记串形如 "| 组件 | 指标 | 目标值 | min | max |"。Prettier 会把表格
    单元格补齐成不同宽度，直接 `find` 会因为空格数量不同而失配——因此这里
    按"单元格内容"构造正则，忽略单元格之间的空白差异。
    """
    cells = [c.strip() for c in marker.split("|")]
    cells = [c for c in cells if c]
    if not cells or len(cells) < 2:
        # 非表格标记（章节标题等）：直接字面查找
        return text.find(marker)
    pattern = r"\|\s*" + r"\s*\|\s*".join(re.escape(c) for c in cells) + r"\s*\|"
    match = re.search(pattern, text)
    return match.start() if match else -1


def section(text, start_marker, end_marker):
    i = find_marker(text, start_marker)
    if i < 0:
        raise SystemExit("找不到章节标记: %r" % start_marker)
    j = text.find(end_marker, i)
    if j < 0:
        raise SystemExit("找不到章节结束标记: %r" % end_marker)
    return text[i:j]


def table_rows(block):
    """抽取 markdown 表格的数据行（跳过表头与分隔行）"""
    rows = []
    for line in block.splitlines():
        line = line.strip()
        if not line.startswith("|"):
            continue
        cells = [c.strip() for c in line.strip("|").split("|")]
        if not cells:
            continue
        if set("".join(cells)) <= set("-: "):   # 分隔行
            continue
        rows.append(cells)
    return rows[1:]   # 丢弃表头


# ----------------------------------------------------------------- §10.1 解析
S101_HEADERS = ["cpu req", "cpu limit", "mem req", "mem limit"]


def parse_101(block):
    """-> {组件键: (副本数, cpu_req_m, cpu_limit_m, mem_req_gib, mem_limit_gib)}"""
    result = {}
    for cells in table_rows(block):
        name = cells[0]
        if "合计" in name:
            continue
        replicas = cells[1]
        # '各 2（合计 8）' -> 8 ; '12' -> 12
        m = re.search(r"合计\s*([0-9]+)", replicas)
        if m:
            total = int(m.group(1))
        else:
            total = int(re.search(r"[0-9]+", replicas).group(0))
        cpu_req = cpu_to_millicores(cells[2])
        cpu_limit = cpu_to_millicores(cells[3])
        mem_req = mem_to_gib(cells[4])
        mem_limit = mem_to_gib(cells[5])
        key = norm_key(name)
        result[key] = (total, cpu_req, cpu_limit, mem_req, mem_limit)
    return result


def main():
    if not os.path.exists(DOC):
        raise SystemExit("找不到 %s" % DOC)
    with open(DOC, encoding="utf-8") as fh:
        text = fh.read()

    # ---------------------------------------------------------- §10.1 解析
    blk101 = section(text, "**10.1 requests / limits 汇总", "**10.2 容量换算")
    fam = parse_101(blk101)

    required = ["agentvisor-api", "agentvisor-worker-health", "agentvisor-orchestration-worker",
                "agentvisor-adapter-runtime", "agentvisor-console", "otel-collector"]
    for key in required:
        check("RM-1", key in fam, "§10.1 缺少组件族: %s" % key)
    if len(fam) < 8:
        fail("RM-1", "§10.1 组件族数量异常: %d（预期 ≥ 8）" % len(fam))

    # ------------------------------------------- RM-2 合计行 == 各行之和
    total_row = None
    for cells in table_rows(blk101):
        if "合计" in cells[0]:
            total_row = cells
            break
    check("RM-2", total_row is not None, "§10.1 未找到合计行")
    if total_row:
        stated = (cpu_to_millicores(total_row[2]), cpu_to_millicores(total_row[3]),
                  mem_to_gib(total_row[4]), mem_to_gib(total_row[5]))
        computed = (sum(v[1] for v in fam.values()),
                    sum(v[2] for v in fam.values()),
                    sum(v[3] for v in fam.values()),
                    sum(v[4] for v in fam.values()))
        names = ["cpu req", "cpu limit", "mem req", "mem limit"]
        for idx, name in enumerate(names):
            check("RM-2", abs(stated[idx] - computed[idx]) < 0.05,
                  "§10.1 合计[%s] 写 %s，实算 %s" % (name, stated[idx], computed[idx]))

    # ------------------------- RM-3 §10.3 应用层合计 == §10.1 合计 − 临时单元
    m_app = re.search(
        r"平台应用层 CPU / 内存 requests 合计\s*\|\s*\*\*([0-9.]+) 核 / ([0-9.]+) GiB\*\*",
        text,
    )
    check("RM-3", m_app is not None, "§10.3 未找到「平台应用层 ... requests 合计」行")
    transient = [k for k in fam if "cleanup" in k or "migrate" in k]
    check("RM-3", len(transient) == 2,
          "§10.1 应有 cleanup 与 migrate 两个临时单元，实得 %d" % len(transient))
    if m_app and len(transient) == 2:
        stated_cpu = float(m_app.group(1))
        stated_mem = float(m_app.group(2))
        cpu = sum(fam[k][1] for k in fam) / 1000.0 - sum(fam[k][1] for k in transient) / 1000.0
        mem = sum(fam[k][3] for k in fam) - sum(fam[k][3] for k in transient)
        check("RM-3", abs(stated_cpu - cpu) < 0.05,
              "§10.3 应用层 CPU 写 %s，实算 %s" % (stated_cpu, round(cpu, 3)))
        check("RM-3", abs(stated_mem - mem) < 0.05,
              "§10.3 应用层内存写 %s，实算 %s" % (stated_mem, round(mem, 3)))

    # ------------------------------------------------ RM-4 HPA 满配包络
    blk7 = section(text, "| 组件 | 指标 | 目标值 | min | max |", "**规则 DT-15**")
    hpa = {}
    for cells in table_rows(blk7):
        key = norm_key(cells[0])
        try:
            hpa[key] = (int(cells[3]), int(cells[4]))   # min, max
        except (ValueError, IndexError):
            continue
    check("RM-4", "agentvisor-api" in hpa, "§7 未解析到 api 的 HPA 行")
    check("RM-4", "agentvisor-adapter-runtime" in hpa, "§7 未解析到 adapter 的 HPA 行")

    # 组件族 -> HPA 行映射
    def hpa_max(*keys):
        for k in keys:
            if k in hpa:
                return hpa[k][1]
        return None

    api_max = hpa_max("agentvisor-api")
    orch_max = hpa_max("agentvisor-orchestration-worker")
    adapter_max = hpa_max("agentvisor-adapter-runtime")
    # §7 的 worker 行覆盖 outbox / alert / task 三个类型；health 未列入，固定 min
    worker_max_each = hpa_max("agentvisor-worker-outbox", "agentvisor-worker-outbox / -alert / -task")
    worker_health_max = hpa.get("agentvisor-worker-health", (2, 2))[1]

    if None not in (api_max, orch_max, adapter_max, worker_max_each):
        # worker 族副本数：§10.1 的 "各 2（合计 8）" → 4 个类型
        worker_types = 4
        worker_total = worker_health_max + worker_max_each * (worker_types - 1)
        worker_pods = worker_total
        per_pod_cpu_req = fam["agentvisor-worker-health"][1] / fam["agentvisor-worker-health"][0]
        per_pod_cpu_lim = fam["agentvisor-worker-health"][2] / fam["agentvisor-worker-health"][0]
        per_pod_mem_req = fam["agentvisor-worker-health"][3] / fam["agentvisor-worker-health"][0]
        per_pod_mem_lim = fam["agentvisor-worker-health"][4] / fam["agentvisor-worker-health"][0]

        api_pods = api_max
        api_cpu_req = fam["agentvisor-api"][1] / fam["agentvisor-api"][0] * api_pods
        api_cpu_lim = fam["agentvisor-api"][2] / fam["agentvisor-api"][0] * api_pods
        api_mem_req = fam["agentvisor-api"][3] / fam["agentvisor-api"][0] * api_pods
        api_mem_lim = fam["agentvisor-api"][4] / fam["agentvisor-api"][0] * api_pods

        orch_pods = orch_max
        orch_cpu_req = fam["agentvisor-orchestration-worker"][1] / fam["agentvisor-orchestration-worker"][0] * orch_pods
        orch_cpu_lim = fam["agentvisor-orchestration-worker"][2] / fam["agentvisor-orchestration-worker"][0] * orch_pods
        orch_mem_req = fam["agentvisor-orchestration-worker"][3] / fam["agentvisor-orchestration-worker"][0] * orch_pods
        orch_mem_lim = fam["agentvisor-orchestration-worker"][4] / fam["agentvisor-orchestration-worker"][0] * orch_pods

        adapter_pods = adapter_max
        ad_cpu_req = fam["agentvisor-adapter-runtime"][1] / fam["agentvisor-adapter-runtime"][0] * adapter_pods
        ad_cpu_lim = fam["agentvisor-adapter-runtime"][2] / fam["agentvisor-adapter-runtime"][0] * adapter_pods
        ad_mem_req = fam["agentvisor-adapter-runtime"][3] / fam["agentvisor-adapter-runtime"][0] * adapter_pods
        ad_mem_lim = fam["agentvisor-adapter-runtime"][4] / fam["agentvisor-adapter-runtime"][0] * adapter_pods

        console_pods = fam["agentvisor-console"][0]
        con_cpu_req = fam["agentvisor-console"][1] / console_pods * console_pods
        con_cpu_lim = fam["agentvisor-console"][2] / console_pods * console_pods
        con_mem_req = fam["agentvisor-console"][3]
        con_mem_lim = fam["agentvisor-console"][4]

        otel_pods = fam["otel-collector"][0]
        otel_cpu_req = fam["otel-collector"][1]
        otel_cpu_lim = fam["otel-collector"][2]
        otel_mem_req = fam["otel-collector"][3]
        otel_mem_lim = fam["otel-collector"][4]

        # ingress 与 otel DaemonSet 不在 §10.1 的合计里（§10.3 单列），按 §3.1 解析
        blk31 = section(text, "**3.1 资源与副本基线", "**3.2 探针")
        ingress_cpu_req = ingress_cpu_lim = ingress_mem_req = ingress_mem_lim = None
        n_ingress_pods = 0
        for cells in table_rows(blk31):
            if "ingress-gateway" not in cells[0]:
                continue
            specs = cells[2].replace("；", ";").split(";")
            lspecs = cells[3].replace("；", ";").split(";")
            n_ingress = int(re.search(r"[0-9]+", cells[1]).group(0))
            ingress_cpu_req = cpu_to_millicores(specs[0].split("/")[0]) * n_ingress
            ingress_mem_req = mem_to_gib(specs[0].split("/")[1]) * n_ingress
            ingress_cpu_lim = cpu_to_millicores(lspecs[0].split("/")[0]) * n_ingress
            ingress_mem_lim = mem_to_gib(lspecs[0].split("/")[1]) * n_ingress
            n_ingress_pods = n_ingress
            break
        check("RM-4", ingress_cpu_req is not None, "§3.1 未解析到 ingress-gateway 规格")

        # otel DaemonSet：每节点 100m / 128Mi；节点数取 §10.3.1 的场景 A
        m_nodes = re.search(r"自建全部依赖\s*(\d+)\s*台", text)
        check("RM-4", m_nodes is not None, "§10.3 未找到「自建全部依赖 N 台」")
        node_count = int(m_nodes.group(1)) if m_nodes else 0
        # otel DaemonSet 每节点 1 个，Pod 数取**节点池上限**（节点池会随 HPA 扩容增长）
        m_pool = re.search(r"节点池上限\s*(\d+)\s*台", text)
        check("RM-4", m_pool is not None, "§10.3 未找到「节点池上限 N 台」")
        pool_max = int(m_pool.group(1)) if m_pool else 0
        ds_cpu_req = 100 * pool_max
        ds_cpu_lim = 500 * pool_max
        ds_mem_req = mem_to_gib("128Mi") * pool_max
        ds_mem_lim = mem_to_gib("256Mi") * pool_max

        tmp_cpu_req = sum(fam[k][1] for k in transient)
        tmp_cpu_lim = sum(fam[k][2] for k in transient)
        tmp_mem_req = sum(fam[k][3] for k in transient)
        tmp_mem_lim = sum(fam[k][4] for k in transient)

        env_cpu_req = (api_cpu_req + per_pod_cpu_req * worker_pods + orch_cpu_req + ad_cpu_req
                       + con_cpu_req + otel_cpu_req + tmp_cpu_req + ds_cpu_req
                       + (ingress_cpu_req or 0))
        env_cpu_lim = (api_cpu_lim + per_pod_cpu_lim * worker_pods + orch_cpu_lim + ad_cpu_lim
                       + con_cpu_lim + otel_cpu_lim + tmp_cpu_lim + ds_cpu_lim
                       + (ingress_cpu_lim or 0))
        env_mem_req = (api_mem_req + per_pod_mem_req * worker_pods + orch_mem_req + ad_mem_req
                       + con_mem_req + otel_mem_req + tmp_mem_req + ds_mem_req
                       + (ingress_mem_req or 0))
        env_mem_lim = (api_mem_lim + per_pod_mem_lim * worker_pods + orch_mem_lim + ad_mem_lim
                       + con_mem_lim + otel_mem_lim + tmp_mem_lim + ds_mem_lim
                       + (ingress_mem_lim or 0))
        env_pods = (api_pods + worker_pods + orch_pods + adapter_pods + console_pods
                    + otel_pods + pool_max + len(transient)
                    + (n_ingress_pods if ingress_cpu_req else 0))

        # 与 §10.3.2 中写下的数字比对
        blk1032 = section(text, "**10.3.2 HPA 满配包络", "**规则 DT-23**")
        m_env = re.search(r"合计\s*=\s*([0-9.]+) 核 req / ([0-9.]+) 核 limit / ([0-9.]+) GiB req / ([0-9.]+) GiB limit",
                           blk1032)
        check("RM-4", m_env is not None, "§10.3.2 未找到「合计 = ...」行")
        if m_env:
            stated = (float(m_env.group(1)), float(m_env.group(2)),
                      float(m_env.group(3)), float(m_env.group(4)))
            computed = (round(env_cpu_req / 1000.0, 1), round(env_cpu_lim / 1000.0, 1),
                        round(env_mem_req, 1), round(env_mem_lim, 1))
            labels = ["cpu req", "cpu limit", "mem req", "mem limit"]
            for idx, label in enumerate(labels):
                check("RM-4", abs(stated[idx] - computed[idx]) < 0.15,
                      "§10.3.2 满配包络[%s] 写 %s，实算 %s" % (label, stated[idx], computed[idx]))

        m_pods = re.search(r"Pod 数上限\s*=\s*[0-9+]+\s*=\s*([0-9]+)", blk1032)
        check("RM-4", m_pods is not None, "§10.3.2 未找到「Pod 数上限」行")
        if m_pods:
            check("RM-4", int(m_pods.group(1)) == env_pods,
                  "§10.3.2 Pod 数上限写 %s，实算 %d" % (m_pods.group(1), env_pods))

        # ------------------------------------------------ RM-5 ResourceQuota
        m_quota = re.search(r"ResourceQuota：`requests\.cpu=([0-9]+)`、`requests\.memory=([0-9.]+)Gi`、"
                            r"`limits\.cpu=([0-9]+)`、`limits\.memory=([0-9.]+)Gi`、`pods=([0-9]+)`", text)
        check("RM-5", m_quota is not None, "§10.3 未找到 ResourceQuota 定义")
        if m_quota:
            q_cpu_req = int(m_quota.group(1))
            q_mem_req = float(m_quota.group(2))
            q_cpu_lim = int(m_quota.group(3))
            q_mem_lim = float(m_quota.group(4))
            q_pods = int(m_quota.group(5))
            check("RM-5", q_cpu_req * 1000 >= env_cpu_req,
                  "ResourceQuota requests.cpu=%d 不足满配需求 %.1f 核" % (q_cpu_req, env_cpu_req / 1000.0))
            check("RM-5", q_cpu_lim * 1000 >= env_cpu_lim,
                  "ResourceQuota limits.cpu=%d 不足满配需求 %.1f 核" % (q_cpu_lim, env_cpu_lim / 1000.0))
            check("RM-5", q_mem_req >= env_mem_req,
                  "ResourceQuota requests.memory=%sGi 不足满配需求 %.1f GiB" % (q_mem_req, env_mem_req))
            check("RM-5", q_mem_lim >= env_mem_lim,
                  "ResourceQuota limits.memory=%sGi 不足满配需求 %.1f GiB" % (q_mem_lim, env_mem_lim))
            check("RM-5", q_pods >= env_pods,
                  "ResourceQuota pods=%d 不足满配需求 %d" % (q_pods, env_pods))

        # ------------------------------------------------ RM-6 节点数推导
        per_node_cpu = 6.7
        per_node_mem = 28.0
        stateful_cpu = 28.0
        app_cpu = sum(fam[k][1] for k in fam if k not in transient) / 1000.0
        ingress_cpu = (ingress_cpu_req or 0) / 1000.0
        tmp_cpu = tmp_cpu_req / 1000.0

        def headroom(n, stateful):
            demand = app_cpu + ingress_cpu + tmp_cpu + stateful + 0.1 * n
            alloc = per_node_cpu * n
            return alloc, demand, (alloc - demand) / demand * 100.0

        for label, stateful, stated_n in (("自建全部依赖", stateful_cpu, node_count),
                                          ("有状态依赖托管", 0.0, None)):
            if stated_n is None:
                continue
            alloc, demand, pct = headroom(stated_n, stateful)
            check("RM-6", demand <= alloc,
                  "§10.3.1 场景「%s」N=%d 时需求 %.1f 核 > 可分配 %.1f 核"
                  % (label, stated_n, demand, alloc))
            check("RM-6", pct >= 10.0,
                  "§10.3.1 场景「%s」N=%d 的核数余量仅 %.1f%%，低于 10%%" % (label, stated_n, pct))

        # 有状态依赖托管场景的台数也必须写进文档
        m_scn_b = re.search(r"有状态依赖托管\s*(\d+)\s*台", text)
        check("RM-6", m_scn_b is not None, "§10.3 未找到「有状态依赖托管 N 台」")
        if m_scn_b:
            n_b = int(m_scn_b.group(1))
            alloc, demand, pct = headroom(n_b, 0.0)
            check("RM-6", demand <= alloc,
                  "§10.3.1 场景「有状态依赖托管」N=%d 时需求 %.1f 核 > 可分配 %.1f 核"
                  % (n_b, demand, alloc))
            check("RM-6", pct >= 10.0,
                  "§10.3.1 场景「有状态依赖托管」N=%d 的核数余量仅 %.1f%%，低于 10%%" % (n_b, pct))

    # ---------------------------- RM-7 节点池上限覆盖 HPA 满配（连带 otel DS）
    m_pool = re.search(r"节点池上限\s*(\d+)\s*台", text)
    check("RM-7", m_pool is not None, "§10.3 未找到「节点池上限 N 台」")
    if m_pool:
        pool_max = int(m_pool.group(1))
        # 平台满配（不含 otel DaemonSet，其 Pod 数随节点数增长）
        blk1032 = section(text, "**10.3.2 HPA 满配包络", "**规则 DT-23**")
        m_env = re.search(r"合计\s*=\s*([0-9.]+) 核 req", blk1032)
        check("RM-7", m_env is not None, "§10.3.2 未找到满配包络合计")
        if m_env:
            platform_full = float(m_env.group(1)) - 0.1 * pool_max   # 减去 DS 的 100m × N

            def need_nodes(stateful_cpu):
                # 6.7N >= 1.1 * (demand_excl_ds + stateful + 0.1N)
                lo, hi = 1, 200
                while lo < hi:
                    mid = (lo + hi) // 2
                    alloc = 6.7 * mid
                    demand = platform_full + stateful_cpu + 0.1 * mid
                    if alloc >= 1.1 * demand:
                        hi = mid
                    else:
                        lo = mid + 1
                return lo

            need_a = need_nodes(28.0)
            need_b = need_nodes(0.0)
            check("RM-7", pool_max >= need_a,
                  "节点池上限 %d 台 < 场景 A 满配所需 %d 台" % (pool_max, need_a))
            check("RM-7", pool_max >= need_b,
                  "节点池上限 %d 台 < 场景 B 满配所需 %d 台" % (pool_max, need_b))
            # 文档写出的推导值必须与实算一致
            m_need = re.search(r"取\s+(\d+) 台（可分配 ([0-9.]+) 核 vs 需求 ([0-9.]+) 核，余量 ([0-9.]+)%）", text)
            check("RM-7", m_need is not None, "§10.3.1 未找到节点池上限的推导结论行")
            if m_need:
                check("RM-7", int(m_need.group(1)) == pool_max,
                      "§10.3.1 推导结论写 %s 台，与「节点池上限 %d 台」不一致"
                      % (m_need.group(1), pool_max))

    # ----------------------------------------------------------------- 报告
    print("=" * 70)
    print("AgentVisor 资源模型一致性校验")
    print("=" * 70)
    print("来源：docs/engineering/deployment-topology.md（§3.1 / §7 / §10.1 / §10.3）")
    print("")
    if FAILURES:
        print("[FAIL] 发现 %d 处不一致（校验项 %d 个）：" % (len(FAILURES), CHECKS))
        for item in FAILURES:
            print("       - %s" % item)
        print("")
        print("=" * 70)
        print("校验结果：失败 %d 项" % len(FAILURES))
        print("=" * 70)
        return 1
    print("[PASS] RM-1  §10.1 组件族齐全（%d 个）" % len(fam))
    print("[PASS] RM-2  §10.1 合计 == 各组件族之和")
    print("[PASS] RM-3  §10.3 应用层合计 == §10.1 合计 − 临时单元")
    print("[PASS] RM-4  HPA 满配包络 == §10.3.2 写下的数字")
    print("[PASS] RM-5  ResourceQuota 覆盖 HPA 满配包络")
    print("[PASS] RM-6  节点数满足需求且核数余量 ≥ 10%")
    print("[PASS] RM-7  节点池上限覆盖 HPA 满配（连带 otel DaemonSet Pod 数）")
    print("")
    print("=" * 70)
    print("校验项 %d 个，失败 0 项" % CHECKS)
    print("=" * 70)
    return 0


if __name__ == "__main__":
    sys.exit(main())
