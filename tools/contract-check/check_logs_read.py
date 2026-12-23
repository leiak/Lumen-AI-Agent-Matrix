#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AgentVisor **日志读侧的实栈端到端自检**（LR-1 ~ LR-20）。

回答的问题：**栈起来了之后，日志读侧真的能查到日志、并且查不到别人的日志吗？**

被测端点：`GET /v1/projects/{project_id}/agents/{agent_id}/logs`
（openapi `getAgentLogs`，权限点 `agent:log_read`）。

它和 `check_metrics_read.py` 分工不同：

- `check_metrics_read.py`：读侧读的是**指标后端**（Prometheus）的数据；
- 本脚本：读侧读的是**日志后端**（Loki）的数据——而日志比指标多两个坑，
  且**两个都不报错**。

## 为什么必须有这个脚本

1. **推得进去 ≠ 查得出来**。日志的写入路径是
   `OTel Collector（OTLP/HTTP JSON）→ otlphttp/loki → Loki`。
   中间任何一环的**标签映射**错了，数据就会静默地变成一个平台查不到的 stream——
   标签名差一个下划线（`agentvisor.tenant_id` → `agentvisor_tenant_id`），
   查询就**返回 0 条**而不是报错。
2. **过滤条件必须走管道**。Loki 里只有**索引标签**能写进 `{…}` 选择器；
   `agentvisor_level` / `agentvisor_trace_id` 是**结构化元数据**，
   写进 `{…}` 会**匹配不到任何 stream**——是"静默的空结果"，不是"匹配到 0 条日志"。
   这是排障时最难查的一类（CT-84）。
3. **级别只能取自声明**。Loki 的 `detected_level` 是**它自己猜**的
   （记录里的 `level` 属性 > 正文里的 level 关键词 > severity），
   于是 `"handled error response"` 这样一条正常日志会被判成 `error`。
   平台只认智能体显式声明的 `agentvisor.level`（O-12a / CT-86）——
   LR-12 的夹具**故意**制造这个冲突。
4. **脱敏必须在出参前**。平台返回的每一条内容都已经是脱敏后的（O-29 / DM-07 / CT-88）。

## 夹具怎么造（不走后门）

夹具走的是**和真实智能体完全一样的写入路径**：OTLP/HTTP JSON 打到
`otel-collector` 的 `/v1/logs`，由 collector 的 `otlphttp/loki` 导出器写进 Loki。
**不**直接写 Loki、不 mock 日志后端——否则这个脚本就退化成了"我在测我自己的 mock"。

## 两条"看不见"的断言为什么是**两段**的

只断言"平台没返回他租户的日志"，在夹具推送**静默失败**时同样会绿——
那等于什么都没测。所以先证明夹具**确实在** Loki 里（直接查 Loki），
再证明平台**没返回**它。

> **诚实边界**：实栈上能触发的是**请求侧注入**（O-35）；
> **结果侧再剔一次**（O-37）在真 Loki 上**不可触发**——选择器已经把
> 标签不匹配的条目挡在外面了。它由单测 `TC-LOG-APP-*` 构造
> "后端返回了别人的数据"这个场景来覆盖。脚本不假装在实栈上验了它。

## 前置条件

1. `docker compose -f deploy/compose/docker-compose.yml up -d` 已执行；
2. 已建库并执行 `docs/data/migrations/0001_baseline.sql`；
3. 已执行 `docs/data/local-dev-seed.sql`（演示租户 / 项目 / 成员）。

## 副作用（本地开发可接受）

- 每次运行向 Loki 写入**五条**自有夹具 + **各一条**他租户 / 同租户他智能体夹具；
  它们是普通的 Loki 日志流，**不会**被平台读到（除自有那五条）。
- LR-20 会临时把演示成员的 `project_members.role` 改成 `viewer`，
  跑完（无论成败）**改回** `project_owner`。

## 用法

    python tools/contract-check/check_logs_read.py
    python tools/contract-check/check_logs_read.py --api http://localhost:18080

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

# 他租户夹具的租户 id：一个**确定不存在**的租户——
# 它的作用是"让 Loki 里有一条本平台永远不该返回的日志流"。
FOREIGN_TENANT_ID = "tn_OTHERtenant0000000000000000"

# 演示 Manifest 已声明的能力（`docs/engineering/local-dev.md` §6.1）：
# `review_contract` / `summarize_clause`。不在其中的一律降级为 `unknown`（O-12）。
DECLARED_CAPABILITY = "review_contract"
UNDECLARED_CAPABILITY = "not_declared_capability_xyz"

# 夹具正文里**故意**埋的明文密钥（断言它们**不得**出现在出参里）。
PLAINTEXT_TOKEN = "abcd1234SECRET"
PLAINTEXT_SECRET_NAME = "db-password"

# Loki 侧的索引标签名（点号被规范化成下划线；`log-catalog.ts` 的
# `LOKI_INDEX_LABEL_KEYS` 是代码真源，这里是脚本侧的**独立**一份——
# 两边对不上就是缺陷，正是这条断言要抓的）。
LOKI_TENANT_LABEL = "agentvisor_tenant_id"
LOKI_PROJECT_LABEL = "agentvisor_project_id"
LOKI_AGENT_LABEL = "agentvisor_agent_id"

# 索引标签**闭集**：恰好四个（身份三元组 + service_name）。
# 这是 ADR-0011 §3 决策 7 与 C-114 的落点——多一个标签，stream 基数就多一个维度；
# 少一个，租户过滤就没有落点。
EXPECTED_INDEX_LABELS = {
    LOKI_TENANT_LABEL,
    LOKI_PROJECT_LABEL,
    LOKI_AGENT_LABEL,
    "service_name",
}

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


def details_of(body):
    """取 `details`（失败时才存在）。"""
    details = body.get("details") if isinstance(body, dict) else None
    return details if isinstance(details, dict) else {}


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


def build_otlp_logs(resource_attrs, records):
    """造一份 OTLP/HTTP JSON 的 `ExportLogsServiceRequest`。

    `resource_attrs` 是**资源属性**——身份三元组走这里，它们在 Loki 侧
    被提升成**索引标签**（`deploy/compose/loki.yaml` 的 `otlp_config`）。

    `records` 是 `[(记录属性字典, 正文, 时间戳(ns)), ...]`——
    记录属性在 Loki 侧落成**结构化元数据**（可做 `| field="value"` 精确过滤）。
    """
    scope_logs = []
    for attrs, body, ts_ns in records:
        record = {
            "timeUnixNano": str(ts_ns),
            "observedTimeUnixNano": str(ts_ns),
            "body": {"stringValue": body},
        }
        if attrs:
            record["attributes"] = [otlp_attribute(k, v) for k, v in attrs.items()]
        scope_logs.append({"scope": {"name": "agentvisor.contract-check"}, "logRecords": [record]})
    return {
        "resourceLogs": [
            {
                "resource": {
                    "attributes": [otlp_attribute(k, v) for k, v in resource_attrs.items()]
                },
                "scopeLogs": scope_logs,
            }
        ]
    }


def push_logs(otel_endpoint, resource_attrs, records):
    """把夹具推到 OTel Collector 的 OTLP/HTTP 日志端点。

    返回 HTTP 状态码。**不**直接写 Loki——走真实写入路径。
    """
    payload = build_otlp_logs(resource_attrs, records)
    req = urllib.request.Request(
        "%s/v1/logs" % otel_endpoint.rstrip("/"),
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as response:
            response.read()
            return response.status
    except urllib.error.HTTPError as error:
        error.read()
        return error.code


# ------------------------------------------------------------------ 直查 Loki


def loki_query_range(loki, selector, start_sec, end_sec, limit=100, categorize=True):
    """直接问 Loki：某个选择器下有哪些日志条目。

    只用于**确认夹具确实在** Loki 里——它是"两段式"断言的前半段，
    也是脚本对"标签映射没跑偏"的独立视角（不经过平台）。

    `categorize=True` 时带 `X-Loki-Response-Encoding-Flags: categorize-labels`：
    `stream` 里就只剩**索引标签**，结构化元数据落到每个 value 的第三个元素。
    **不带**这个头的话，Loki 会把结构化元数据**合并进** `stream`——
    于是"索引标签有哪几个"这个问题会被元数据污染，看起来标签集炸了，
    其实只是没让 Loki 把两者分开。
    """
    query = urllib.parse.urlencode(
        {
            "query": selector,
            "start": str(int(start_sec)),
            "end": str(int(end_sec)),
            "limit": str(limit),
        }
    )
    url = "%s/loki/api/v1/query_range?%s" % (loki.rstrip("/"), query)
    headers = {"X-Loki-Response-Encoding-Flags": "categorize-labels"} if categorize else {}
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as response:
            body = json.loads(response.read().decode("utf-8"))
    except Exception as error:  # pragma: no cover - 环境异常
        raise RuntimeError("查询 Loki 失败：%s" % error)
    if not isinstance(body, dict) or body.get("status") != "success":
        raise RuntimeError("Loki 返回异常：%s" % json.dumps(body, ensure_ascii=False)[:200])
    result = body.get("data", {}).get("result")
    return result if isinstance(result, list) else []


def loki_lines(result):
    """把 Loki 的返回摊平成"正文列表"。"""
    lines = []
    for stream in result:
        if not isinstance(stream, dict):
            continue
        for value in stream.get("values") or []:
            if isinstance(value, list) and len(value) >= 2 and isinstance(value[1], str):
                lines.append(value[1])
    return lines


def loki_streams(result):
    """把 Loki 的返回摊平成"stream 标签集合列表"。"""
    streams = []
    for stream in result:
        if isinstance(stream, dict) and isinstance(stream.get("stream"), dict):
            streams.append(stream["stream"])
    return streams


# ------------------------------------------------------------------ 主流程


def main():
    parser = argparse.ArgumentParser(description="AgentVisor 日志读侧实栈自检")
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
        "--loki",
        default="http://localhost:3100",
        help="Loki 基地址（只用于确认夹具已入库，不作为被测接口）",
    )
    parser.add_argument(
        "--postgres-container",
        default=DEFAULT_POSTGRES_CONTAINER,
        help="Postgres 容器名（LR-20 需要直接写库改角色）",
    )
    args = parser.parse_args()

    api = args.api or ("http://localhost:%d" % read_env_port())
    keycloak = args.keycloak.rstrip("/")
    project_url = "%s/v1/projects/%s" % (api, DEMO_PROJECT_ID)

    print("日志读侧实栈自检")
    print("  平台 API : %s" % api)
    print("  Keycloak : %s" % keycloak)
    print("  OTel     : %s" % args.otel)
    print("  Loki     : %s" % args.loki)

    # ------------------------------------------------------------ LR-1 取令牌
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
    if not record("LR-1", status == 200 and isinstance(token, str), "取令牌 HTTP %s" % status):
        print("  提示：Keycloak 没起来，或 realm / client / 用户不对"
              "（见 deploy/compose/keycloak/agentvisor-realm.json）")
        return 2

    auth = {"Authorization": "Bearer %s" % token}

    # ------------------------------------------------- LR-2 注册演示智能体
    manifest = load_manifest(args.base_url)
    status, body = request(
        "POST",
        "%s/agents/register" % project_url,
        body={"manifest": manifest},
        headers={**auth, "Idempotency-Key": str(uuid.uuid4())},
    )
    agent_id = data_of(body).get("agent_id")
    if not record(
        "LR-2",
        status in (200, 201) and isinstance(agent_id, str),
        "注册演示智能体 HTTP %s agent_id=%s" % (status, agent_id),
    ):
        print("  失败详情：%s" % json.dumps(body, ensure_ascii=False)[:400])
        return 1

    # ---------------------------------------------------------- 夹具的时间轴
    now = time.time()
    range_end = now + 120
    range_start = now - 3600
    base_ns = int(now * 1e9)

    # 五条自有夹具：每条一个**独立的**目的，断言时靠**正文里的标记**定位。
    own_marker = "LRown"
    fixtures = [
        # (记录属性, 正文)
        (
            # ① 级别**故意**与 Loki 的猜测冲突：
            #    `level` 属性 = error、正文含 "error" 关键词 → Loki 的
            #    `detected_level` 会判成 error；`agentvisor.level` = info。
            #    平台必须返回 info（CT-86 / O-12a）。
            {
                "agentvisor.level": "info",
                "agentvisor.event": "fixture_level_conflict",
                "agentvisor.capability": DECLARED_CAPABILITY,
                "level": "error",
            },
            "%s declared_level_conflict handled error response for order 42" % own_marker,
        ),
        (
            {
                "agentvisor.level": "error",
                "agentvisor.event": "fixture_error",
                "agentvisor.capability": DECLARED_CAPABILITY,
            },
            "%s plain error entry" % own_marker,
        ),
        (
            {
                "agentvisor.level": "info",
                "agentvisor.event": "fixture_undeclared_capability",
                "agentvisor.capability": UNDECLARED_CAPABILITY,
            },
            "%s undeclared capability entry" % own_marker,
        ),
        (
            # ④ **没有**能力属性 → 出参里 `capability` 字段应当**省略**，
            #    而不是塞 `null`、也不是塞 `unknown`。
            {
                "agentvisor.level": "warn",
                "agentvisor.event": "fixture_no_capability",
            },
            "%s entry without capability attribute" % own_marker,
        ),
        (
            # ⑤ 脱敏靶子：明文 token + `secret_ref`（三段形态）。
            {
                "agentvisor.level": "info",
                "agentvisor.event": "fixture_masking",
            },
            "%s login request token=%s secret://vault/proj-1/%s"
            % (own_marker, PLAINTEXT_TOKEN, PLAINTEXT_SECRET_NAME),
        ),
    ]

    own_resource = {
        "service.name": "agentvisor-demo",
        "agentvisor.tenant_id": DEMO_TENANT_ID,
        "agentvisor.project_id": DEMO_PROJECT_ID,
        "agentvisor.agent_id": agent_id,
    }

    own_records = []
    for index, (attrs, text) in enumerate(fixtures):
        own_records.append((attrs, text, base_ns + index * 1000000))

    # --------------------------------------------------- LR-3 推送自有夹具
    push_status = push_logs(args.otel, own_resource, own_records)
    record("LR-3", push_status == 200, "推送自有租户日志夹具 HTTP %s" % push_status)

    # --------------------------------------------------- LR-4 他租户夹具
    foreign_resource = dict(own_resource)
    foreign_resource["agentvisor.tenant_id"] = FOREIGN_TENANT_ID
    foreign_marker = "LRforeign"
    push_status = push_logs(
        args.otel,
        foreign_resource,
        [({"agentvisor.level": "info"}, "%s tenant isolation probe" % foreign_marker,
          base_ns + 10 * 1000000)],
    )
    record("LR-4", push_status == 200, "推送他租户日志夹具 HTTP %s" % push_status)

    # ------------------------------------- LR-5 同租户他智能体的夹具
    foreign_agent_id = "agt_%s" % ulid()
    foreign_agent_resource = dict(own_resource)
    foreign_agent_resource["agentvisor.agent_id"] = foreign_agent_id
    other_agent_marker = "LRother"
    push_status = push_logs(
        args.otel,
        foreign_agent_resource,
        [({"agentvisor.level": "info"}, "%s agent isolation probe" % other_agent_marker,
          base_ns + 11 * 1000000)],
    )
    record("LR-5", push_status == 200, "推送同租户他智能体夹具 HTTP %s" % push_status)

    # ------------------------------- LR-6 夹具**确实在** Loki 里（两段式的前半段）
    own_selector = '{%s="%s", %s="%s", %s="%s"}' % (
        LOKI_TENANT_LABEL,
        DEMO_TENANT_ID,
        LOKI_PROJECT_LABEL,
        DEMO_PROJECT_ID,
        LOKI_AGENT_LABEL,
        agent_id,
    )
    own_streams = []
    own_lines = []
    for _ in range(20):
        own_streams = loki_query_range(args.loki, own_selector, range_start, range_end)
        own_lines = loki_lines(own_streams)
        if any(own_marker in line for line in own_lines):
            break
        time.sleep(1)
    # 索引标签必须是**闭集**：恰好四个（身份三元组 + service_name）。
    # 多一个标签，stream 基数就多一个维度；少一个，租户过滤就没有落点（C-114）。
    own_labels = set()
    for stream in loki_streams(own_streams):
        own_labels |= set(stream.keys())
    record(
        "LR-6",
        any(own_marker in line for line in own_lines)
        and own_labels == EXPECTED_INDEX_LABELS,
        "夹具确实在 Loki 里（命中 %d 条，索引标签=%s）"
        % (
            len(own_lines),
            "、".join(sorted(own_labels)) or "无",
        ),
    )

    # 他租户 / 他智能体的夹具也要**确实在** Loki 里——
    # 否则"看不见"这条断言是空的（夹具没推成功时同样成立）。
    foreign_selector = '{%s="%s"}' % (LOKI_TENANT_LABEL, FOREIGN_TENANT_ID)
    foreign_lines = []
    for _ in range(20):
        foreign_lines = loki_lines(loki_query_range(args.loki, foreign_selector, range_start, range_end))
        if any(foreign_marker in line for line in foreign_lines):
            break
        time.sleep(1)
    foreign_agent_selector = '{%s="%s", %s="%s", %s="%s"}' % (
        LOKI_TENANT_LABEL,
        DEMO_TENANT_ID,
        LOKI_PROJECT_LABEL,
        DEMO_PROJECT_ID,
        LOKI_AGENT_LABEL,
        foreign_agent_id,
    )
    foreign_agent_lines = []
    for _ in range(20):
        foreign_agent_lines = loki_lines(
            loki_query_range(args.loki, foreign_agent_selector, range_start, range_end)
        )
        if any(other_agent_marker in line for line in foreign_agent_lines):
            break
        time.sleep(1)

    # ------------------------------------------------------ LR-7 读日志（主路径）
    logs_url = "%s/agents/%s/logs" % (project_url, agent_id)
    query = urllib.parse.urlencode(
        {
            "range_start": _iso(range_start),
            "range_end": _iso(range_end),
            "page": 1,
            "page_size": 20,
        }
    )
    status, body = request("GET", "%s?%s" % (logs_url, query), headers=auth)
    payload = data_of(body)
    items = payload.get("items") if isinstance(payload.get("items"), list) else []
    record(
        "LR-7",
        status == 200
        and body.get("code") == CODE_SUCCESS
        and envelope_ok(body)
        and isinstance(items, list)
        and len(items) >= 1,
        "读日志 HTTP %s items=%d" % (status, len(items)),
    )
    if status != 200:
        print("  失败详情：%s" % json.dumps(body, ensure_ascii=False)[:400])
        return 1

    # ------------------------------------------------------ LR-8 出参形状
    record(
        "LR-8",
        all(key in payload for key in ("items", "page", "page_size", "total", "has_next"))
        and payload.get("page") == 1
        and payload.get("page_size") == 20
        and isinstance(payload.get("total"), int)
        and isinstance(payload.get("has_next"), bool),
        "出参含 items / page / page_size / total / has_next（total=%s has_next=%s）"
        % (payload.get("total"), payload.get("has_next")),
    )

    # ------------------------------------------------------ LR-9 值回来了
    messages = [str(item.get("message", "")) for item in items]
    record(
        "LR-9",
        any(own_marker in message for message in messages),
        "返回项里含夹具正文（命中 %d 条含标记的项）"
        % len([m for m in messages if own_marker in m]),
    )

    # ---------------------------- LR-10 他租户**看不见**（两段式：先证实在 Loki）
    returned_agents = {item.get("agent_id") for item in items}
    record(
        "LR-10",
        len(foreign_lines) >= 1
        and returned_agents <= {agent_id}
        and not any(foreign_marker in message for message in messages),
        "他租户日志不可见（Loki 里 %d 条，平台返回的 agent_id=%s）"
        % (len(foreign_lines), "、".join(sorted(str(a) for a in returned_agents))),
    )

    # ------------------------------ LR-11 同租户他智能体**看不见**（两段式）
    record(
        "LR-11",
        len(foreign_agent_lines) >= 1
        and returned_agents <= {agent_id}
        and not any(other_agent_marker in message for message in messages),
        "同租户他智能体的日志不可见（Loki 里 %d 条）" % len(foreign_agent_lines),
    )

    # ------------------ LR-12 级别取自**声明**，不是 Loki 的 detected_level
    conflict_item = _find_item(items, "declared_level_conflict")
    plain_error_item = _find_item(items, "plain error entry")
    record(
        "LR-12",
        conflict_item is not None
        and conflict_item.get("level") == "info"
        and plain_error_item is not None
        and plain_error_item.get("level") == "error",
        "级别取自 agentvisor.level（冲突条目 level=%s，明文 error 条目 level=%s）"
        % (
            conflict_item.get("level") if conflict_item else "无",
            plain_error_item.get("level") if plain_error_item else "无",
        ),
    )

    # ----------------------------------------------- LR-13 按级别过滤
    status, body = request(
        "GET",
        "%s?%s" % (logs_url, _with(query, {"level": "info"})),
        headers=auth,
    )
    info_items = data_of(body).get("items")
    info_items = info_items if isinstance(info_items, list) else []
    record(
        "LR-13",
        status == 200
        and len(info_items) >= 1
        and all(item.get("level") == "info" for item in info_items)
        and not any(item.get("level") == "error" for item in info_items),
        "level=info 只返回 info 条目（返回 %d 条，级别集合=%s）"
        % (
            len(info_items),
            "、".join(sorted({str(item.get("level")) for item in info_items})),
        ),
    )

    # ------------------------------------------- LR-14 能力白名单裁剪
    declared_item = _find_item(info_items, "declared_level_conflict") or _find_item(
        items, "declared_level_conflict"
    )
    undeclared_item = _find_item(items, "undeclared capability entry")
    no_capability_item = _find_item(items, "entry without capability attribute")
    record(
        "LR-14",
        declared_item is not None
        and declared_item.get("capability") == DECLARED_CAPABILITY
        and undeclared_item is not None
        and undeclared_item.get("capability") == "unknown"
        and no_capability_item is not None
        and "capability" not in no_capability_item,
        "能力白名单裁剪（已声明=%s，未声明=%s，无能力字段=%s）"
        % (
            declared_item.get("capability") if declared_item else "无",
            undeclared_item.get("capability") if undeclared_item else "无",
            "省略" if no_capability_item and "capability" not in no_capability_item else "未省略",
        ),
    )

    # ------------------------------------------------------ LR-15 正文已脱敏
    masked_item = _find_item(items, "login request")
    masked_message = str(masked_item.get("message", "")) if masked_item else ""
    record(
        "LR-15",
        masked_item is not None
        and PLAINTEXT_TOKEN not in masked_message
        and PLAINTEXT_SECRET_NAME not in masked_message
        and "[REDACTED]" in masked_message
        and "secret://vault/proj-1/" in masked_message,
        "正文已脱敏（token 明文=%s，secret 名=%s，打码串=%s）"
        % (
            "仍可见" if PLAINTEXT_TOKEN in masked_message else "不可见",
            "仍可见" if PLAINTEXT_SECRET_NAME in masked_message else "不可见",
            "[REDACTED]" in masked_message,
        ),
    )

    # ---------------------------------------------------------- LR-16 分页
    page1_query = _with(query, {"page": 1, "page_size": 2})
    page2_query = _with(query, {"page": 2, "page_size": 2})
    _, body1 = request("GET", "%s?%s" % (logs_url, page1_query), headers=auth)
    _, body2 = request("GET", "%s?%s" % (logs_url, page2_query), headers=auth)
    page1 = data_of(body1).get("items")
    page1 = page1 if isinstance(page1, list) else []
    page2 = data_of(body2).get("items")
    page2 = page2 if isinstance(page2, list) else []
    page1_keys = {(item.get("timestamp"), item.get("message")) for item in page1}
    page2_keys = {(item.get("timestamp"), item.get("message")) for item in page2}
    record(
        "LR-16",
        len(page1) == 2
        and len(page2) == 2
        and not (page1_keys & page2_keys)
        and isinstance(data_of(body1).get("has_next"), bool)
        and data_of(body1).get("has_next") is True,
        "分页（第 1 页 %d 条 / 第 2 页 %d 条，重叠 %d 条，has_next=%s）"
        % (
            len(page1),
            len(page2),
            len(page1_keys & page2_keys),
            data_of(body1).get("has_next"),
        ),
    )

    # ------------------------------------------- LR-17 缺 range_start → 400
    status, body = request(
        "GET",
        "%s?%s" % (logs_url, _with(query, {"range_start": None})),
        headers=auth,
    )
    record(
        "LR-17",
        status == 400
        and body.get("code") == CODE_INVALID_PARAM
        and details_of(body).get("field") == "range_start",
        "缺 range_start HTTP %s code=%s field=%s"
        % (status, body.get("code"), details_of(body).get("field")),
    )

    # --------------------------------------------- LR-18 level 非法 → 400
    status, body = request(
        "GET",
        "%s?%s" % (logs_url, _with(query, {"level": "fatal"})),
        headers=auth,
    )
    record(
        "LR-18",
        status == 400
        and body.get("code") == CODE_INVALID_PARAM
        and details_of(body).get("field") == "level",
        "level 取值非法 HTTP %s code=%s field=%s"
        % (status, body.get("code"), details_of(body).get("field")),
    )

    # ------------------------------- LR-19 调用方自带 tenant_id → 400
    status, body = request(
        "GET",
        "%s?%s" % (logs_url, _with(query, {"tenant_id": FOREIGN_TENANT_ID})),
        headers=auth,
    )
    record(
        "LR-19",
        status == 400
        and body.get("code") == CODE_INVALID_PARAM
        and details_of(body).get("field") == "tenant_id",
        "调用方自带 tenant_id HTTP %s code=%s field=%s"
        % (status, body.get("code"), details_of(body).get("field")),
    )

    # ============================== LR-20 角色边界：viewer 没有 agent:log_read
    try:
        psql(
            "UPDATE project_members SET role = 'viewer' "
            "WHERE user_id = '%s' AND project_id = '%s'" % (DEMO_USER_SUB, DEMO_PROJECT_ID),
            args.postgres_container,
        )
        status, body = request("GET", "%s?%s" % (logs_url, query), headers=auth)
        record(
            "LR-20",
            status == 403
            and body.get("code") == CODE_ROLE_FORBIDDEN
            and details_of(body).get("required_action") == "agent:log_read",
            "viewer 读日志 HTTP %s code=%s required_action=%s"
            % (status, body.get("code"), details_of(body).get("required_action")),
        )
    except Exception as error:  # pragma: no cover - 环境异常
        record("LR-20", False, "角色边界检查异常：%s" % error)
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
        print("日志读侧自检：%d 项失败（检查 %d 项）" % (len(failures), len(RESULTS)))
        for rule, _, message in failures:
            print("  FAIL  %-6s %s" % (rule, message))
        return 1
    print("日志读侧自检：全部通过（%d 项）" % len(RESULTS))
    return 0


def _find_item(items, needle):
    """在返回项里按正文片段定位一条（找不到返回 None）。"""
    for item in items or []:
        if needle in str(item.get("message", "")):
            return item
    return None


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
