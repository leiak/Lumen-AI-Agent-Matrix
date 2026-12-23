#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AgentVisor **指标读侧的实栈端到端自检**（MR-1 ~ MR-21）。

回答的问题：**栈起来了之后，指标读侧真的能查到数据、并且查不到别人的数据吗？**

被测端点：`GET /v1/projects/{project_id}/agents/{agent_id}/metrics`
（openapi `getAgentMetrics`，权限点 `agent:metric_read`）。

它和 `check_observability_read.py` 分工不同：

- `check_observability_read.py`：读侧**平台自己存的**数据（调用流水 / 调用链 / 审计）；
- 本脚本：读侧**指标后端**（Prometheus）的数据——这条路上多了一个
  **外部系统**，也就多了一类单测永远抓不到的错。

## 为什么必须有这个脚本

指标读侧是整个平台里**唯一**一条"数据在平台之外"的读路径：
调用流水在 PostgreSQL 里，读错了还能在库里翻出来；指标在 Prometheus 里，
读错了只能对着一个**空数组**发愁。所以这条路径有三个只能在实栈上暴露的失败模式：

1. **推得进去 ≠ 查得出来**。指标的写入路径是
   `OTel Collector（OTLP/HTTP JSON）→ prometheusremotewrite → Prometheus`，
   中间任何一环的**名字映射**或**标签映射**错了，数据就会静默地变成
   一个平台查不到的序列名——而 Prometheus 对"收到了一条我认识的指标"
   永远不会报错。
2. **过滤只发生在请求侧**。平台在 PromQL 里强制注入
   `tenant_id` / `project_id` / `agent_id`（O-24），但注入是**请求侧**的保证；
   结果侧还要再剔一次（O-27）。只有实栈能证明"**别人的序列真的看不见**"，
   而不是"我们请求里写了过滤条件"。
3. **闭集是真的闭集**。指标标签是**闭集**（O-10）：Prometheus 会自动附上
   `job` / `instance` 这类它自己的维度，出参前必须被剔掉——否则调用方会
   拿到一个**契约里没有**的标签，前端按契约渲染就会少一列。

## 夹具怎么造（不走后门）

夹具走的是**和真实智能体完全一样的写入路径**：OTLP/HTTP JSON 打到
`otel-collector` 的 `/v1/metrics`，由 collector 的 `prometheusremotewrite`
导出器写进 Prometheus。**不**直接写 Prometheus、不 mock 指标后端——
否则这个脚本就退化成了"我在测我自己的 mock"。

> 指标名映射：OTel 的单调求和 `agent_call_total` 会被 collector 归一化为
> 计数器族 `agent_call`，落库时 Prometheus 再补回 `_total`——**净结果就是
> `agent_call_total`**。MR-6 直接断言这一点：名字映射错了，脚本会红。

## 前置条件

1. `docker compose -f deploy/compose/docker-compose.yml up -d` 已执行；
2. 已建库并执行 `docs/data/migrations/0001_baseline.sql`；
3. 已执行 `docs/data/local-dev-seed.sql`（演示租户 / 项目 / 成员）。

## 副作用（本地开发可接受）

- 每次运行向 Prometheus 写入**三条**夹具序列（自有租户 / 他租户 / 同租户他智能体）；
  它们是普通的 Prometheus 序列，**不会**被平台读到（除第一条），
  留在 Prometheus 里也不影响任何业务逻辑。
- MR-20 会临时把演示成员的 `project_members.role` 改成 `viewer`，
  跑完（无论成败）**改回** `project_owner`。

## 用法

    python tools/contract-check/check_metrics_read.py
    python tools/contract-check/check_metrics_read.py --api http://localhost:18080

退出码：0 = 全部通过；1 = 有失败项；2 = 环境不满足（栈没起 / seed 没做）
"""

import argparse
import json
import os
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # pragma: no cover
    pass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# 演示链路的常量与 HTTP 助手**复用** check_demo_flow.py——同一份真源，
# 不在本脚本里再抄一遍（抄一遍就会漂）。
from check_demo_flow import (  # noqa: E402
    DEMO_CLIENT_ID,
    DEMO_PASSWORD,
    DEMO_PROJECT_ID,
    DEMO_TENANT_ID,
    DEMO_USER_SUB,
    DEMO_USERNAME,
    load_manifest,
    read_env_port,
    request,
)

# 契约里的错误码（与 `docs/contracts/error-codes.yaml` 一致）。
CODE_SUCCESS = 0
CODE_INVALID_PARAM = 10001
CODE_NOT_FOUND = 10004
CODE_UNAUTHENTICATED = 40002
CODE_ROLE_FORBIDDEN = 40004

# 包络恒定 6 字段（C-18）。
ENVELOPE_FIELDS = {"code", "message", "data", "trace_id", "request_id", "timestamp"}

# 演示环境（`docs/data/local-dev-seed.sql`）。
DEMO_ENVIRONMENT_ID = "env_01HZY7K9Q2M4N6P8R0T2V4X6Y8"

# 他租户夹具的租户 id：一个**确定不存在**的租户——
# 它的作用是"让 Prometheus 里有一条本平台永远不该返回的序列"。
FOREIGN_TENANT_ID = "tn_OTHERtenant0000000000000000"

# 指标目录里的闭集标签（`apps/api/src/domain/observability/metric-catalog.ts`）。
CLOSED_LABELS = {
    "tenant_id",
    "project_id",
    "environment_id",
    "agent_id",
    "capability",
    "call_kind",
    "result",
    "status",
}

# 夹具值：三条序列用不同的值，断言时能靠值定位"是哪一条漏了"。
OWN_VALUE = 42
FOREIGN_TENANT_VALUE = 4242
FOREIGN_AGENT_VALUE = 2424

DEFAULT_POSTGRES_CONTAINER = "agentvisor-postgres"
DATABASE_NAME = "agentvisor"

RESULTS = []


def record(rule, ok, message):
    """记一条检查结果并打印。"""
    RESULTS.append((rule, ok, message))
    print("  %s  %-6s %s" % ("PASS" if ok else "FAIL", rule, message))
    return ok


def ulid():
    """生成 26 位 Crockford Base32 ULID（与平台的 ID 形状一致）。"""
    crockford = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
    timestamp = int(time.time() * 1000)
    out = ""
    for _ in range(10):
        out = crockford[timestamp % 32] + out
        timestamp //= 32
    out += "".join(secrets.choice(crockford) for _ in range(16))
    return out


def psql(sql, container=DEFAULT_POSTGRES_CONTAINER):
    """在容器里以超级用户跑一条 SQL，返回去空白的 stdout。"""
    proc = subprocess.run(
        [
            "docker",
            "exec",
            "-i",
            container,
            "psql",
            "-U",
            "postgres",
            "-d",
            DATABASE_NAME,
            "-tAc",
            sql,
        ],
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        raise RuntimeError("psql 失败：%s" % (proc.stderr or proc.stdout).strip()[:300])
    return proc.stdout.strip()


def data_of(body):
    """取 `data`（失败时恒为 null）。"""
    data = body.get("data") if isinstance(body, dict) else None
    return data if isinstance(data, dict) else {}


def envelope_ok(body):
    """包络字段集是否恒定 6 项（失败时多一个 `details`）。"""
    if not isinstance(body, dict):
        return False
    keys = set(body.keys())
    return keys == ENVELOPE_FIELDS or keys == ENVELOPE_FIELDS | {"details"}


# ------------------------------------------------------------------ OTLP 夹具


def otlp_attribute(key, value):
    """OTLP JSON 的字符串属性。"""
    return {"key": key, "value": {"stringValue": value}}


def build_otlp_payload(series):
    """造一份 OTLP/HTTP JSON 的 `ExportMetricsServiceRequest`。

    `series` 是 `[(标签字典, 整数值), ...]`。
    聚合语义用**累积**（`aggregationTemporality=2`）：Prometheus 存的就是累积值。
    """
    now_ns = int(time.time() * 1e9)
    start_ns = now_ns - 600 * 1000000000
    data_points = []
    for labels, value in series:
        data_points.append(
            {
                "attributes": [otlp_attribute(key, val) for key, val in labels.items()],
                "startTimeUnixNano": str(start_ns),
                "timeUnixNano": str(now_ns),
                "asInt": str(value),
            }
        )
    return {
        "resourceMetrics": [
            {
                "resource": {"attributes": [otlp_attribute("service.name", "agentvisor-fixture")]},
                "scopeMetrics": [
                    {
                        "scope": {"name": "agentvisor.contract-check"},
                        "metrics": [
                            {
                                "name": "agent_call_total",
                                "unit": "1",
                                "sum": {
                                    "aggregationTemporality": 2,
                                    "isMonotonic": True,
                                    "dataPoints": data_points,
                                },
                            }
                        ],
                    }
                ],
            }
        ]
    }


def push_metrics(otel_endpoint, series):
    """把夹具推到 OTel Collector 的 OTLP/HTTP 端点。

    返回 HTTP 状态码。**不**直接写 Prometheus——走真实写入路径。
    """
    payload = build_otlp_payload(series)
    req = urllib.request.Request(
        "%s/v1/metrics" % otel_endpoint.rstrip("/"),
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as response:
            response.read()
            return response.status
    except urllib.error.HTTPError as error:
        error.read()
        return error.code


def prometheus_series(prometheus, selector):
    """直接问 Prometheus：某组标签下的序列有哪些。"""
    query = urllib.parse.urlencode({"query": selector})
    url = "%s/api/v1/query?%s" % (prometheus.rstrip("/"), query)
    try:
        with urllib.request.urlopen(url, timeout=15) as response:
            body = json.loads(response.read().decode("utf-8"))
    except Exception as error:  # pragma: no cover - 环境异常
        raise RuntimeError("查询 Prometheus 失败：%s" % error)
    if not isinstance(body, dict) or body.get("status") != "success":
        raise RuntimeError("Prometheus 返回异常：%s" % json.dumps(body, ensure_ascii=False)[:200])
    result = body.get("data", {}).get("result")
    return result if isinstance(result, list) else []


# ------------------------------------------------------------------ 主流程


def main():
    parser = argparse.ArgumentParser(description="AgentVisor 指标读侧实栈自检")
    parser.add_argument("--api", default=None, help="平台 API 基地址（默认读 .env 的 API_PORT）")
    parser.add_argument("--keycloak", default="http://localhost:8081", help="Keycloak 基地址")
    parser.add_argument(
        "--base-url",
        default="http://agent-demo:8080",
        help="演示智能体的 base_url（平台在容器里跑时必须用服务名）",
    )
    parser.add_argument(
        "--otel",
        default="http://localhost:24318",
        help="OTel Collector 的 OTLP/HTTP 端点（宿主侧端口，见 .env 的 OTEL_HTTP_PORT）",
    )
    parser.add_argument(
        "--prometheus",
        default="http://localhost:9090",
        help="Prometheus 基地址（只用于确认夹具已入库，不作为被测接口）",
    )
    parser.add_argument(
        "--postgres-container",
        default=DEFAULT_POSTGRES_CONTAINER,
        help="Postgres 容器名（MR-20 需要直接写库改角色）",
    )
    args = parser.parse_args()

    api = args.api or ("http://localhost:%d" % read_env_port())
    keycloak = args.keycloak.rstrip("/")
    project_url = "%s/v1/projects/%s" % (api, DEMO_PROJECT_ID)

    print("指标读侧实栈自检")
    print("  平台 API   : %s" % api)
    print("  Keycloak   : %s" % keycloak)
    print("  OTel       : %s" % args.otel)
    print("  Prometheus : %s" % args.prometheus)

    # ------------------------------------------------------------ MR-1 取令牌
    status, body = request(
        "POST",
        "%s/realms/agentvisor/protocol/openid-connect/token" % keycloak,
        form={
            "client_id": DEMO_CLIENT_ID,
            "username": DEMO_USERNAME,
            "password": DEMO_PASSWORD,
            "grant_type": "password",
        },
    )
    token = body.get("access_token") if isinstance(body, dict) else None
    if not record("MR-1", status == 200 and isinstance(token, str), "取令牌 HTTP %s" % status):
        print("  提示：Keycloak 没起来，或 realm / client / 用户不对"
              "（见 deploy/compose/keycloak/agentvisor-realm.json）")
        return 2

    auth = {"Authorization": "Bearer %s" % token}

    # ------------------------------------------------- MR-2 注册演示智能体
    manifest = load_manifest(args.base_url)
    status, body = request(
        "POST",
        "%s/agents/register" % project_url,
        body={"manifest": manifest},
        headers={**auth, "Idempotency-Key": str(uuid.uuid4())},
    )
    agent_id = data_of(body).get("agent_id")
    if not record(
        "MR-2",
        status in (200, 201) and isinstance(agent_id, str),
        "注册演示智能体 HTTP %s agent_id=%s" % (status, agent_id),
    ):
        print("  失败详情：%s" % json.dumps(body, ensure_ascii=False)[:400])
        return 1

    # ---------------------------------------------- MR-3~MR-5 推入三条夹具序列
    base_labels = {
        "tenant_id": DEMO_TENANT_ID,
        "project_id": DEMO_PROJECT_ID,
        "environment_id": DEMO_ENVIRONMENT_ID,
        "agent_id": agent_id,
        "capability": "summarize_clause",
        "call_kind": "sync",
        "result": "success",
    }
    foreign_tenant_labels = dict(base_labels)
    foreign_tenant_labels["tenant_id"] = FOREIGN_TENANT_ID
    foreign_agent_labels = dict(base_labels)
    foreign_agent_labels["agent_id"] = "agt_%s" % ulid()

    push_status = push_metrics(args.otel, [(base_labels, OWN_VALUE)])
    record("MR-3", push_status == 200, "推送自有租户夹具 HTTP %s" % push_status)

    push_status = push_metrics(args.otel, [(foreign_tenant_labels, FOREIGN_TENANT_VALUE)])
    record("MR-4", push_status == 200, "推送他租户夹具 HTTP %s" % push_status)

    push_status = push_metrics(args.otel, [(foreign_agent_labels, FOREIGN_AGENT_VALUE)])
    record("MR-5", push_status == 200, "推送同租户他智能体夹具 HTTP %s" % push_status)

    # MR-6：夹具已入库，且**序列名**恰好是 `agent_call_total`。
    # 这一条同时验了 collector 的"名字归一化"——映射错了数据就查不到。
    selector = '{tenant_id="%s",project_id="%s"}' % (DEMO_TENANT_ID, DEMO_PROJECT_ID)
    names = []
    stored = []
    for _ in range(20):
        stored = prometheus_series(args.prometheus, selector)
        names = [item.get("metric", {}).get("__name__") for item in stored]
        if "agent_call_total" in names:
            break
        time.sleep(1)
    record(
        "MR-6",
        "agent_call_total" in names,
        "Prometheus 已入库，序列名=%s" % "、".join(sorted({str(n) for n in names})),
    )

    # ---------------------------------------------------- MR-7 读指标（主路径）
    range_end = time.time() + 120
    range_start = range_end - 300
    metrics_url = "%s/agents/%s/metrics" % (project_url, agent_id)
    query = urllib.parse.urlencode(
        {
            "metric": "agent_call_total",
            "range_start": _iso(range_start),
            "range_end": _iso(range_end),
            "step_sec": 30,
        }
    )
    status, body = request("GET", "%s?%s" % (metrics_url, query), headers=auth)
    payload = data_of(body)
    series = payload.get("series") if isinstance(payload.get("series"), list) else []
    record(
        "MR-7",
        status == 200
        and body.get("code") == CODE_SUCCESS
        and envelope_ok(body)
        and isinstance(series, list)
        and len(series) >= 1,
        "读指标 HTTP %s series=%d" % (status, len(series)),
    )
    if status != 200:
        print("  失败详情：%s" % json.dumps(body, ensure_ascii=False)[:400])
        return 1

    record(
        "MR-8",
        payload.get("step_sec") == 30
        and isinstance(payload.get("range_start"), str)
        and isinstance(payload.get("range_end"), str),
        "出参含 step_sec / range_start / range_end（MetricsResponse 形状）",
    )

    # MR-9：自有序列的值回来了。
    values = [
        point.get("value")
        for item in series
        for point in (item.get("points") if isinstance(item.get("points"), list) else [])
        if isinstance(point.get("value"), (int, float))
    ]
    record(
        "MR-9",
        OWN_VALUE in values,
        "返回的采样点里含夹具值 %d（实际取值=%s）" % (OWN_VALUE, sorted(set(values))[:6]),
    )

    # MR-10：标签是**闭集**——Prometheus 自带的 `job` / `instance` 必须被剔掉。
    extra_labels = set()
    for item in series:
        labels = item.get("labels") if isinstance(item.get("labels"), dict) else {}
        extra_labels |= set(labels.keys()) - CLOSED_LABELS
    record(
        "MR-10",
        not extra_labels,
        "返回标签全部落在闭集内（越界标签=%s）" % ("、".join(sorted(extra_labels)) or "无"),
    )

    # MR-11：他租户的序列**看不见**（O-24 注入 + O-27 剔除）。
    #
    # 断言是**两段**的：先证明"这条他租户的序列**确实在 Prometheus 里**"，
    # 再证明"平台**没有**把它返回"。少了前一段，这条断言就是**空的**——
    # 夹具根本没推成功时，"看不见"同样成立，但它证明不了任何隔离。
    foreign_tenant_selector = '{tenant_id="%s"}' % FOREIGN_TENANT_ID
    foreign_stored = []
    for _ in range(20):
        foreign_stored = prometheus_series(args.prometheus, foreign_tenant_selector)
        if foreign_stored:
            break
        time.sleep(1)
    tenants = {
        item.get("labels", {}).get("tenant_id")
        for item in series
        if isinstance(item.get("labels"), dict)
    }
    record(
        "MR-11",
        len(foreign_stored) >= 1
        and tenants <= {DEMO_TENANT_ID}
        and FOREIGN_TENANT_VALUE not in values,
        "他租户序列不可见（Prometheus 里 %d 条，平台返回的 tenant_id=%s）"
        % (len(foreign_stored), "、".join(sorted(str(t) for t in tenants))),
    )

    # MR-12：同租户但**另一个智能体**的序列也不可见（同样两段式断言）。
    foreign_agent_selector = '{tenant_id="%s",project_id="%s",agent_id="%s"}' % (
        DEMO_TENANT_ID,
        DEMO_PROJECT_ID,
        foreign_agent_labels["agent_id"],
    )
    foreign_agent_stored = []
    for _ in range(20):
        foreign_agent_stored = prometheus_series(args.prometheus, foreign_agent_selector)
        if foreign_agent_stored:
            break
        time.sleep(1)
    agent_ids = {
        item.get("labels", {}).get("agent_id")
        for item in series
        if isinstance(item.get("labels"), dict)
    }
    record(
        "MR-12",
        len(foreign_agent_stored) >= 1
        and agent_ids <= {agent_id}
        and FOREIGN_AGENT_VALUE not in values,
        "同租户他智能体的序列不可见（Prometheus 里 %d 条，平台返回的 agent_id=%s）"
        % (len(foreign_agent_stored), "、".join(sorted(str(a) for a in agent_ids))),
    )

    # ------------------------------------------------ MR-13 指标名不在闭集内
    status, body = request(
        "GET",
        "%s?%s" % (metrics_url, _with(query, {"metric": "agent_call_total_v2"})),
        headers=auth,
    )
    details = body.get("details") if isinstance(body, dict) else None
    details = details if isinstance(details, dict) else {}
    record(
        "MR-13",
        status == 400
        and body.get("code") == CODE_INVALID_PARAM
        and details.get("field") == "metric",
        "指标名不在闭集内 HTTP %s code=%s field=%s"
        % (status, body.get("code"), details.get("field")),
    )

    # ---------------------------------------------------- MR-14 缺 metric
    status, body = request(
        "GET",
        "%s?%s" % (metrics_url, _with(query, {"metric": None})),
        headers=auth,
    )
    details = body.get("details") if isinstance(body, dict) else None
    details = details if isinstance(details, dict) else {}
    record(
        "MR-14",
        status == 400
        and body.get("code") == CODE_INVALID_PARAM
        and details.get("field") == "metric",
        "缺 metric HTTP %s code=%s field=%s" % (status, body.get("code"), details.get("field")),
    )

    # ------------------------------------------- MR-15 step_sec 低于下界
    status, body = request(
        "GET",
        "%s?%s" % (metrics_url, _with(query, {"step_sec": 5})),
        headers=auth,
    )
    details = body.get("details") if isinstance(body, dict) else None
    details = details if isinstance(details, dict) else {}
    record(
        "MR-15",
        status == 400
        and body.get("code") == CODE_INVALID_PARAM
        and details.get("field") == "step_sec",
        "step_sec 越界 HTTP %s code=%s field=%s" % (status, body.get("code"), details.get("field")),
    )

    # ------------------------------------------------ MR-16 未知查询参数
    status, body = request(
        "GET",
        "%s?%s" % (metrics_url, _with(query, {"labels": "x"})),
        headers=auth,
    )
    details = body.get("details") if isinstance(body, dict) else None
    details = details if isinstance(details, dict) else {}
    record(
        "MR-16",
        status == 400
        and body.get("code") == CODE_INVALID_PARAM
        and details.get("field") == "labels",
        "未知查询参数 HTTP %s code=%s field=%s" % (status, body.get("code"), details.get("field")),
    )

    # ------------------------------- MR-17 调用方自带 tenant_id → 必须被拒
    status, body = request(
        "GET",
        "%s?%s" % (metrics_url, _with(query, {"tenant_id": FOREIGN_TENANT_ID})),
        headers=auth,
    )
    details = body.get("details") if isinstance(body, dict) else None
    details = details if isinstance(details, dict) else {}
    record(
        "MR-17",
        status == 400
        and body.get("code") == CODE_INVALID_PARAM
        and details.get("field") == "tenant_id",
        "调用方自带 tenant_id HTTP %s code=%s field=%s"
        % (status, body.get("code"), details.get("field")),
    )

    # ------------------------------------------------------ MR-18 无令牌
    status, body = request("GET", "%s?%s" % (metrics_url, query))
    record(
        "MR-18",
        status == 401 and body.get("code") == CODE_UNAUTHENTICATED,
        "无令牌 HTTP %s code=%s" % (status, body.get("code")),
    )

    # ------------------------------- MR-19 智能体不属于本项目 → 404
    status, body = request(
        "GET",
        "%s?%s" % (metrics_url.replace(agent_id, "agt_%s" % ulid()), query),
        headers=auth,
    )
    record(
        "MR-19",
        status == 404 and body.get("code") == CODE_NOT_FOUND,
        "智能体不属于本项目 HTTP %s code=%s" % (status, body.get("code")),
    )

    # --------------------------- MR-20 时间范围非法（start >= end）→ 400
    status, body = request(
        "GET",
        "%s?%s" % (metrics_url, _with(query, {"range_start": _iso(range_end), "range_end": _iso(range_start)})),
        headers=auth,
    )
    record(
        "MR-20",
        status == 400 and body.get("code") == CODE_INVALID_PARAM,
        "时间范围非法 HTTP %s code=%s" % (status, body.get("code")),
    )

    # ============================== MR-21 角色边界：viewer 没有 agent:metric_read
    try:
        psql(
            "UPDATE project_members SET role = 'viewer' "
            "WHERE user_id = '%s' AND project_id = '%s'" % (DEMO_USER_SUB, DEMO_PROJECT_ID),
            args.postgres_container,
        )
        status, body = request("GET", "%s?%s" % (metrics_url, query), headers=auth)
        details = body.get("details") if isinstance(body, dict) else None
        details = details if isinstance(details, dict) else {}
        record(
            "MR-21",
            status == 403
            and body.get("code") == CODE_ROLE_FORBIDDEN
            and details.get("required_action") == "agent:metric_read",
            "viewer 读指标 HTTP %s code=%s required_action=%s"
            % (status, body.get("code"), details.get("required_action")),
        )
    except Exception as error:  # pragma: no cover - 环境异常
        record("MR-21", False, "角色边界检查异常：%s" % error)
    finally:
        try:
            psql(
                "UPDATE project_members SET role = 'project_owner' "
                "WHERE user_id = '%s' AND project_id = '%s'" % (DEMO_USER_SUB, DEMO_PROJECT_ID),
                args.postgres_container,
            )
            print("  ----  已还原演示成员角色")
        except Exception as error:  # pragma: no cover
            print("  警告：还原失败（%s）——请手工把 project_members.role 改回 project_owner" % error)

    # ------------------------------------------------------------ 汇总
    failures = [item for item in RESULTS if not item[1]]
    print("")
    if failures:
        print("指标读侧自检：%d 项失败（检查 %d 项）" % (len(failures), len(RESULTS)))
        for rule, _, message in failures:
            print("  FAIL  %-6s %s" % (rule, message))
        return 1
    print("指标读侧自检：全部通过（%d 项）" % len(RESULTS))
    return 0


def _iso(seconds):
    """Unix 秒 → ISO 8601（毫秒精度，UTC）。"""
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(seconds)) + ".000Z"


def _with(query, overrides):
    """在已编码好的查询串上覆盖若干参数（值为 `None` 表示删除该参数）。"""
    pairs = urllib.parse.parse_qsl(query, keep_blank_values=True)
    result = []
    for key, value in pairs:
        if key in overrides:
            continue
        result.append((key, value))
    for key, value in overrides.items():
        if value is not None:
            result.append((key, str(value)))
    return urllib.parse.urlencode(result)


if __name__ == "__main__":
    sys.exit(main())
