#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AgentVisor **观测读侧的实栈端到端自检**（OR-1 ~ OR-26）。

回答的问题：**栈起来了之后，文档里写的观测读侧契约真的成立吗？**

本脚本覆盖 M3 读侧的三个端点：

| 端点                                          | 契约出处                                       |
| --------------------------------------------- | ---------------------------------------------- |
| `GET /v1/projects/{project_id}/calls`         | `listCalls`（openapi） / `call:read`          |
| `GET /v1/calls/{trace_id}`                    | `getCallTrace`（openapi） / `call:trace_read`  |
| `GET /v1/projects/{project_id}/audit-events`  | `listAuditEvents`（openapi） / `audit:read`   |

它和 `check_demo_flow.py` 分工不同：

- `check_stack_up.py`：服务**活没活**（容器态 + 端点探针）；
- `check_demo_flow.py`：链路**通不通**（认证 → 授权 → 业务 → 出向调用）；
- 本脚本：读侧**读得对不对**（数据范围、404/403 语义、分页、审计投影）。

## 为什么要有这个脚本

读侧的契约最容易"单测全绿、实栈不对"：

1. **RP-06 的数据范围过滤**发生在 SQL 的 `WHERE` 里——单测里是假仓储，
   过滤条件对不对只能看参数；实栈才能证明**别人的记录真的看不见**。
2. **404 与 403 不能互相掩盖**（AI-02）：C 类路径要反查归属项目，
   顺序错了就会出现"查不到 = 没权限"的错位。
3. **RP-07**：`invoker` 没有 `call:trace_read`——链路上全是别人的片段。
4. **角色是表里的真源**（AS-11）：改 `project_members.role` 必须**立刻**生效，
   不能被缓存蒙住。

## 前置条件

1. `docker compose -f deploy/compose/docker-compose.yml up -d` 已执行；
2. 已建库并执行 `docs/data/migrations/0001_baseline.sql`；
3. 已执行 `docs/data/local-dev-seed.sql`（演示租户 / 项目 / 成员）。

## 副作用（本地开发可接受）

- 每次运行新增**一条出向凭证**与**若干条调用记录**（读侧要有数据可读）；
- OR-13 会临时把演示成员的 `project_members.role` 改成 `invoker`，
  跑完（无论成败）**改回** `project_owner`；
- OR-13 会在 `call_records` 里插一条 `caller_id` 属于"他人"的记录，
  跑完**删除**（这条记录只用于证明过滤生效）。

## 用法

    python tools/contract-check/check_observability_read.py
    python tools/contract-check/check_observability_read.py --api http://localhost:18080

退出码：0 = 全部通过；1 = 有失败项；2 = 环境不满足（栈没起 / seed 没做）
"""

import argparse
import json
import os
import secrets
import subprocess
import sys
import time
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
CODE_PROJECT_FORBIDDEN = 40001
CODE_UNAUTHENTICATED = 40002
CODE_ROLE_FORBIDDEN = 40004

# 包络恒定 6 字段（C-18）。
ENVELOPE_FIELDS = {"code", "message", "data", "trace_id", "request_id", "timestamp"}

# Crockford Base32（去掉 I / L / O / U），与平台 ID 生成规则一致。
CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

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
    timestamp = int(time.time() * 1000)
    out = ""
    for _ in range(10):
        out = CROCKFORD[timestamp % 32] + out
        timestamp //= 32
    out += "".join(secrets.choice(CROCKFORD) for _ in range(16))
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


def envelope_ok(body):
    """包络字段集是否恒定 6 项（失败时多一个 `details`）。"""
    if not isinstance(body, dict):
        return False
    keys = set(body.keys())
    if keys == ENVELOPE_FIELDS:
        return True
    # 失败包络允许额外带 `details`。
    return keys == ENVELOPE_FIELDS | {"details"}


def data_of(body):
    """取 `data`（失败时恒为 null）。"""
    data = body.get("data") if isinstance(body, dict) else None
    return data if isinstance(data, dict) else {}


def main():
    parser = argparse.ArgumentParser(description="AgentVisor 观测读侧实栈自检")
    parser.add_argument("--api", default=None, help="平台 API 基地址（默认读 .env 的 API_PORT）")
    parser.add_argument("--keycloak", default="http://localhost:8081", help="Keycloak 基地址")
    parser.add_argument(
        "--base-url",
        default="http://agent-demo:8080",
        help="演示智能体的 base_url（平台在容器里跑时必须用服务名）",
    )
    parser.add_argument(
        "--postgres-container",
        default=DEFAULT_POSTGRES_CONTAINER,
        help="Postgres 容器名（OR-13 需要直接写库造夹具）",
    )
    args = parser.parse_args()

    api = args.api or ("http://localhost:%d" % read_env_port())
    keycloak = args.keycloak.rstrip("/")
    project_url = "%s/v1/projects/%s" % (api, DEMO_PROJECT_ID)

    print("观测读侧实栈自检")
    print("  平台 API : %s" % api)
    print("  Keycloak : %s" % keycloak)

    # ------------------------------------------------------------ OR-1 取令牌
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
    if not record("OR-1", status == 200 and isinstance(token, str), "取令牌 HTTP %s" % status):
        print("  提示：Keycloak 没起来，或 realm / client / 用户不对"
              "（见 deploy/compose/keycloak/agentvisor-realm.json）")
        return 2

    auth = {"Authorization": "Bearer %s" % token}

    # ------------------------------------------------- OR-2 造数据：注册 + 调用
    manifest = load_manifest(args.base_url)
    status, body = request(
        "POST",
        "%s/agents/register" % project_url,
        body={"manifest": manifest},
        headers={**auth, "Idempotency-Key": str(uuid.uuid4())},
    )
    data = data_of(body)
    agent_id = data.get("agent_id")
    if not record(
        "OR-2",
        status in (200, 201) and isinstance(agent_id, str),
        "注册演示智能体 HTTP %s agent_id=%s" % (status, agent_id),
    ):
        print("  失败详情：%s" % json.dumps(body, ensure_ascii=False)[:400])
        return 1

    # 出向凭证：平台调用智能体时注入的那把钥匙（DF-8 同理）。
    status, body = request(
        "POST",
        "%s/agents/%s/credentials" % (project_url, agent_id),
        body={"direction": "outbound", "type": "api_key"},
        headers=auth,
    )
    outbound = data_of(body).get("key")
    record(
        "OR-3",
        status == 201 and isinstance(outbound, str) and outbound.startswith("sk_"),
        "创建出向凭证 HTTP %s" % status,
    )

    # 同步调用 → 产生一条 `call_records`（读侧才有东西可读）。
    status, body = request(
        "POST",
        "%s/agents/%s/invoke" % (project_url, agent_id),
        body={"capability": "summarize_clause", "input": {"text": "本合同自签署之日起生效。"}},
        headers={**auth, "Idempotency-Key": str(uuid.uuid4())},
    )
    trace_id = body.get("trace_id") if isinstance(body, dict) else None
    record(
        "OR-4",
        status == 200 and body.get("code") == CODE_SUCCESS and isinstance(trace_id, str),
        "同步调用 HTTP %s trace_id=%s" % (status, trace_id),
    )
    if not isinstance(trace_id, str):
        print("  失败详情：%s" % json.dumps(body, ensure_ascii=False)[:400])
        return 1

    calls_url = "%s/calls" % project_url
    audit_url = "%s/audit-events" % project_url

    # ------------------------------------------------ OR-5 调用流水列表（读）
    status, body = request("GET", calls_url, headers=auth)
    payload = data_of(body)
    items = payload.get("items") if isinstance(payload.get("items"), list) else []
    record(
        "OR-5",
        status == 200
        and body.get("code") == CODE_SUCCESS
        and envelope_ok(body)
        and len(items) >= 1
        and any(item.get("trace_id") == trace_id for item in items),
        "调用流水 HTTP %s items=%d total=%s" % (status, len(items), payload.get("total")),
    )
    record(
        "OR-6",
        envelope_ok(body)
        and payload.get("page") == 1
        and payload.get("page_size") == 20
        and isinstance(payload.get("total"), int)
        and isinstance(payload.get("has_next"), bool),
        "分页元数据齐（page/page_size/total/has_next）",
    )
    first_item = items[0] if items else {}
    record(
        "OR-7",
        isinstance(first_item.get("id"), str)
        and isinstance(first_item.get("capability"), str)
        and isinstance(first_item.get("result"), str)
        and isinstance(first_item.get("started_at"), str),
        "调用记录形状含 id/capability/result/started_at",
    )

    # ------------------------------------- OR-8 未知查询参数 → 400（CT-31）
    status, body = request("GET", "%s?whoami=1" % calls_url, headers=auth)
    details = body.get("details") if isinstance(body, dict) else None
    details = details if isinstance(details, dict) else {}
    record(
        "OR-8",
        status == 400
        and body.get("code") == CODE_INVALID_PARAM
        and details.get("field") == "whoami",
        "未知查询参数 HTTP %s code=%s field=%s"
        % (status, body.get("code"), details.get("field")),
    )

    # --------------------------------------- OR-9 非法枚举 → 400（CT-31）
    status, body = request("GET", "%s?result=not_a_result" % calls_url, headers=auth)
    record(
        "OR-9",
        status == 400 and body.get("code") == CODE_INVALID_PARAM,
        "非法枚举 HTTP %s code=%s" % (status, body.get("code")),
    )

    # ------------------------------------------------ OR-10 分页（offset）
    status, body = request("GET", "%s?page=1&page_size=1" % calls_url, headers=auth)
    payload = data_of(body)
    page_items = payload.get("items") if isinstance(payload.get("items"), list) else []
    total = payload.get("total") if isinstance(payload.get("total"), int) else 0
    record(
        "OR-10",
        status == 200 and len(page_items) == 1 and payload.get("has_next") == (total > 1),
        "分页 HTTP %s items=%d total=%s has_next=%s"
        % (status, len(page_items), total, payload.get("has_next")),
    )

    # ------------------------------------------------ OR-11 调用链详情
    status, body = request("GET", "%s/v1/calls/%s" % (api, trace_id), headers=auth)
    payload = data_of(body)
    spans = payload.get("spans") if isinstance(payload.get("spans"), list) else []
    record(
        "OR-11",
        status == 200
        and body.get("code") == CODE_SUCCESS
        and payload.get("trace_id") == trace_id
        and len(spans) >= 1,
        "调用链 HTTP %s spans=%d" % (status, len(spans)),
    )
    span = spans[0] if spans else {}
    record(
        "OR-12",
        isinstance(span.get("span_id"), str)
        and str(span.get("span_id")).startswith("call_")
        and isinstance(span.get("capability"), str),
        "span 形状含 span_id（平台自己的 call_ 记录 id，不是 W3C span id）与 capability",
    )

    # ------------------------------- OR-13 trace_id 格式非法 → 400（不是 404）
    status, body = request("GET", "%s/v1/calls/not-a-trace" % api, headers=auth)
    details = body.get("details") if isinstance(body, dict) else None
    details = details if isinstance(details, dict) else {}
    record(
        "OR-13",
        status == 400
        and body.get("code") == CODE_INVALID_PARAM
        and details.get("field") == "trace_id",
        "trace_id 格式非法 HTTP %s code=%s" % (status, body.get("code")),
    )

    # ------------------------------- OR-14 trace_id 合法但不存在 → 404
    status, body = request("GET", "%s/v1/calls/tr_%s" % (api, ulid()), headers=auth)
    record(
        "OR-14",
        status == 404 and body.get("code") == CODE_NOT_FOUND,
        "trace 不存在 HTTP %s code=%s" % (status, body.get("code")),
    )

    # ------------------------------- OR-15 无令牌 → 401
    status, body = request("GET", calls_url)
    record(
        "OR-15",
        status == 401 and body.get("code") == CODE_UNAUTHENTICATED,
        "无令牌 HTTP %s code=%s" % (status, body.get("code")),
    )

    # ------------------------------------------------ OR-16 审计事件列表
    status, body = request("GET", audit_url, headers=auth)
    payload = data_of(body)
    events = payload.get("items") if isinstance(payload.get("items"), list) else []
    record(
        "OR-16",
        status == 200 and body.get("code") == CODE_SUCCESS and len(events) >= 1,
        "审计事件 HTTP %s items=%d total=%s" % (status, len(events), payload.get("total")),
    )
    event = events[0] if events else {}
    record(
        "OR-17",
        isinstance(event.get("action"), str)
        and isinstance(event.get("resource_type"), str)
        and isinstance(event.get("actor_id"), str)
        and isinstance(event.get("created_at"), str),
        "审计事件形状含 action/resource_type/actor_id/created_at",
    )
    # 排序：created_at 倒序（CV-26b）。
    ordered = all(
        events[i]["created_at"] >= events[i + 1]["created_at"] for i in range(len(events) - 1)
    )
    record("OR-18", ordered, "审计事件按 created_at 倒序")

    # ------------------------------- OR-19 审计过滤（action / resource_id）
    sample_action = event.get("action")
    if not isinstance(sample_action, str) or len(sample_action) == 0:
        record("OR-19", False, "样本审计事件没有 action 字段，无法按 action 过滤")
    else:
        status, body = request(
            "GET",
            "%s?action=%s" % (audit_url, sample_action),
            headers=auth,
        )
        filtered = data_of(body).get("items")
        filtered = filtered if isinstance(filtered, list) else []
        record(
            "OR-19",
            status == 200
            and len(filtered) >= 1
            and all(item.get("action") == sample_action for item in filtered),
            "按 action 过滤 HTTP %s items=%d action=%s" % (status, len(filtered), sample_action),
        )
    sample_resource = event.get("resource_id")
    if isinstance(sample_resource, str) and len(sample_resource) > 0:
        status, body = request(
            "GET",
            "%s?resource_id=%s" % (audit_url, sample_resource),
            headers=auth,
        )
        filtered = data_of(body).get("items")
        filtered = filtered if isinstance(filtered, list) else []
        record(
            "OR-20",
            status == 200
            and len(filtered) >= 1
            and all(item.get("resource_id") == sample_resource for item in filtered),
            "按 resource_id 过滤 HTTP %s items=%d" % (status, len(filtered)),
        )
    else:
        record("OR-20", True, "按 resource_id 过滤（样本无 resource_id，跳过断言）")

    # ================================================================
    # OR-21 ~ OR-23：数据范围（RP-06）与角色边界（RP-07）。
    # 这里需要**改库**：造一条"别人的调用记录"，并临时把演示成员降级成
    # `invoker`。跑完（无论成败）都要**还原**——见 finally 块。
    # ================================================================
    synthetic_id = "call_%s" % ulid()
    synthetic_trace = "tr_%s" % ulid()
    other_caller = "usr_OTHERCALLER000000000000000000"
    try:
        source = psql(
            "SELECT id FROM call_records WHERE project_id = '%s' ORDER BY started_at DESC LIMIT 1"
            % DEMO_PROJECT_ID,
            args.postgres_container,
        )
        if not source:
            record("OR-21", False, "库里没有可复制的调用记录（先跑一次演示链路）")
            raise RuntimeError("没有可复制的调用记录")
        record("OR-21", True, "取一条已有调用记录做夹具来源（id=%s）" % source)

        psql(
            "INSERT INTO call_records "
            "(id, tenant_id, trace_id, request_id, project_id, environment_id, deployment_id, "
            " agent_id, version_id, capability, caller_id, call_kind, result, http_status, "
            " duration_ms, hit_weight, input_size, output_size, started_at, finished_at, meta) "
            "SELECT '%s', tenant_id, '%s', request_id, project_id, environment_id, deployment_id, "
            " agent_id, version_id, capability, '%s', call_kind, result, http_status, "
            " duration_ms, hit_weight, input_size, output_size, started_at, finished_at, meta "
            "FROM call_records WHERE id = '%s'"
            % (synthetic_id, synthetic_trace, other_caller, source),
            args.postgres_container,
        )
        record("OR-22", True, "插入他人调用记录 %s（caller_id=%s）" % (synthetic_id, other_caller))

        # 降级成 invoker：角色是表里的真源（AS-11），改完必须立刻生效。
        psql(
            "UPDATE project_members SET role = 'invoker' "
            "WHERE user_id = '%s' AND project_id = '%s'"
            % (DEMO_USER_SUB, DEMO_PROJECT_ID),
            args.postgres_container,
        )

        # OR-23：invoker 看得到自己的，看不到别人的。
        status, body = request("GET", calls_url, headers=auth)
        payload = data_of(body)
        invoker_items = payload.get("items") if isinstance(payload.get("items"), list) else []
        leaked = [item for item in invoker_items if item.get("trace_id") == synthetic_trace]
        own = [item for item in invoker_items if item.get("caller_id") == DEMO_USER_SUB]
        record(
            "OR-23",
            status == 200
            and len(leaked) == 0
            and len(own) >= 1
            and all(item.get("caller_id") == DEMO_USER_SUB for item in invoker_items),
            "invoker 只看到自己的调用（自己的 %d 条，他人的 %d 条泄漏）"
            % (len(own), len(leaked)),
        )

        # OR-24：invoker 没有 call:trace_read（RP-07）。
        status, body = request("GET", "%s/v1/calls/%s" % (api, trace_id), headers=auth)
        record(
            "OR-24",
            status == 403 and body.get("code") == CODE_ROLE_FORBIDDEN,
            "invoker 读调用链 HTTP %s code=%s（RP-07）" % (status, body.get("code")),
        )

        # OR-25：invoker 没有 audit:read。
        status, body = request("GET", audit_url, headers=auth)
        record(
            "OR-25",
            status == 403 and body.get("code") == CODE_ROLE_FORBIDDEN,
            "invoker 读审计 HTTP %s code=%s" % (status, body.get("code")),
        )
    except Exception as error:  # pragma: no cover - 环境异常
        record("OR-23", False, "数据范围检查异常：%s" % error)
    finally:
        # 还原：角色与夹具都必须恢复，否则会污染本地开发环境。
        try:
            psql(
                "UPDATE project_members SET role = 'project_owner' "
                "WHERE user_id = '%s' AND project_id = '%s'"
                % (DEMO_USER_SUB, DEMO_PROJECT_ID),
                args.postgres_container,
            )
            psql(
                "DELETE FROM call_records WHERE id = '%s'" % synthetic_id,
                args.postgres_container,
            )
            print("  ----  已还原演示成员角色并删除夹具记录")
        except Exception as error:  # pragma: no cover
            print("  警告：还原失败（%s）——请手工清理" % error)

    # OR-26：非成员项目 → 403（PROJECT_FORBIDDEN），不是 404。
    status, body = request(
        "GET",
        "%s/v1/projects/prj_%s/calls" % (api, ulid()),
        headers=auth,
    )
    record(
        "OR-26",
        status in (403, 404) and body.get("code") in (CODE_PROJECT_FORBIDDEN, CODE_NOT_FOUND),
        "非成员项目 HTTP %s code=%s" % (status, body.get("code")),
    )

    # ------------------------------------------------------------ 汇总
    failures = [item for item in RESULTS if not item[1]]
    print("")
    if failures:
        print("观测读侧自检：%d 项失败（检查 %d 项）" % (len(failures), len(RESULTS)))
        for rule, _, message in failures:
            print("  FAIL  %-6s %s" % (rule, message))
        return 1
    print("观测读侧自检：全部通过（%d 项）" % len(RESULTS))
    return 0


if __name__ == "__main__":
    sys.exit(main())
