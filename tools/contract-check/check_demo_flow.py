#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AgentVisor **演示链路端到端自检**（DF-1 ~ DF-11）。

回答的问题：**栈起来了之后，文档里写的演示链路真的能跑通吗？**
[local-dev.md §6](../../docs/engineering/local-dev.md) 的演示链路是：
取令牌 → 列出智能体 → 注册智能体 → 建入向凭证 → 心跳上报 →
**建出向凭证 → 同步调用 → 异步受理 → 轮询任务到终态**。

它和 `check_stack_up.py` 分工不同：
  - `check_stack_up.py`：服务**活没活**（容器态 + 端点探针）；
  - 本脚本：链路**通不通**（认证 → 授权 → 业务 → 出向调用）。

## 为什么要有这个脚本

栈"绿"不等于链路"通"。本脚本实际抓出过三类**真缺陷**：
  1. `AUTH_OIDC_JWKS_URL` 写成 `http://localhost:8081/...`——容器内的
     `localhost` 是 api 容器自己，JWKS 永远拉不到，**所有**用户令牌一律 40002；
  2. realm 没导入 / `tenant_id` claim 与库里的租户对不上——
     令牌能验签，但权限判定处拿不到项目；
  3. **出向凭证与 Manifest 之间没有对账路径**——平台自持的出向凭证引用
     刻意不暴露，1.1 Manifest 引用的密钥平台根本解析不到，调用一律
     `401 / 20003`（已由 C-113 裁决为"1.0 承载式"）。

所以"契约"必须能在**真栈**上被断言，而不是只停在文档里。

## 前置条件

  1. `docker compose -f deploy/compose/docker-compose.yml up -d` 已执行；
  2. 已建库并执行 `docs/data/database-ddl.sql`；
  3. 已执行 `docs/data/local-dev-seed.sql`（演示租户 / 项目 / 成员）。

## 副作用（本地开发可接受）

  - 每次运行会**新增一条入向凭证**（DF-6）与**一条出向凭证**（DF-8）——
    凭证明文只返回一次，幂等重放（DF-5 命中幂等）时不会重发，
    所以演示链路必须自己拿一把新钥匙。
  - 首次运行会注册演示智能体；之后重跑命中幂等（`200` + `idempotent=true`），
    不会再产生第二个智能体。

## 用法

    python tools/contract-check/check_demo_flow.py
    python tools/contract-check/check_demo_flow.py --api http://localhost:18080

退出码：0 = 全部通过；1 = 有失败项；2 = 环境不满足（栈没起 / seed 没做）
"""

import argparse
import base64
import io
import json
import os
import re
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

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
LOCAL_DEV_DOC = os.path.join(ROOT, "docs", "engineering", "local-dev.md")
COMPOSE_ENV = os.path.join(ROOT, "deploy", "compose", ".env")

# 演示链路用的固定标识——与 `docs/data/local-dev-seed.sql`、
# `deploy/compose/keycloak/agentvisor-realm.json` 三处必须一致。
DEMO_TENANT_ID = "tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8"
DEMO_PROJECT_ID = "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8"
DEMO_USER_SUB = "9f1c0d7a-4b2e-4a6c-8d3f-5e7a9b1c2d3e"
DEMO_USERNAME = "demo"
DEMO_PASSWORD = "demo"
DEMO_CLIENT_ID = "agentvisor-console"
DEMO_AUDIENCE = "agentvisor"

RESULTS = []


def record(rule, ok, message):
    RESULTS.append((rule, ok, message))
    print("  %s  %-6s %s" % ("PASS" if ok else "FAIL", rule, message))
    return ok


def request(method, url, body=None, headers=None, form=None):
    """发一个请求，返回 (status, json_body)。HTTP 错误也返回响应体（包络里有原因）。"""
    data = None
    request_headers = dict(headers or {})
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        request_headers.setdefault("Content-Type", "application/json")
    elif form is not None:
        # OIDC token 端点是 **表单编码**，不是 JSON。
        data = urllib.parse.urlencode(form).encode("utf-8")
        request_headers.setdefault("Content-Type", "application/x-www-form-urlencoded")
    req = urllib.request.Request(url, data=data, headers=request_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as response:
            raw = response.read().decode("utf-8")
            status = response.status
    except urllib.error.HTTPError as error:
        raw = error.read().decode("utf-8")
        status = error.code
    try:
        return status, json.loads(raw)
    except json.JSONDecodeError:
        return status, {"_raw": raw}


def decode_claims(token):
    payload = token.split(".")[1]
    payload += "=" * (-len(payload) % 4)
    return json.loads(base64.urlsafe_b64decode(payload))


def load_manifest(base_url_override):
    """从 local-dev.md §6.1 取演示 Manifest（**唯一真源**，不在脚本里复制一份）。"""
    text = io.open(LOCAL_DEV_DOC, encoding="utf-8").read()
    start = text.index("### 6.1 准备 Manifest")
    match = re.search(r"```json\n(.*?)\n```", text[start:], re.S)
    if match is None:
        raise RuntimeError("local-dev.md §6.1 里找不到 Manifest 的 JSON 代码块")
    manifest = json.loads(match.group(1))
    if base_url_override is not None:
        manifest["runtime"]["base_url"] = base_url_override
    return manifest


def read_env_port():
    if not os.path.isfile(COMPOSE_ENV):
        return 8080
    for line in io.open(COMPOSE_ENV, encoding="utf-8"):
        line = line.strip()
        if line.startswith("API_PORT="):
            return int(line.partition("=")[2])
    return 8080


def main():
    parser = argparse.ArgumentParser(description="AgentVisor 演示链路端到端自检")
    parser.add_argument("--api", default=None, help="平台 API 基地址（默认读 .env 的 API_PORT）")
    parser.add_argument("--keycloak", default="http://localhost:8081", help="Keycloak 基地址")
    parser.add_argument(
        "--base-url",
        default="http://agent-demo:8080",
        help="演示智能体的 base_url（默认 compose 服务名；平台在容器里跑时必须用服务名）",
    )
    args = parser.parse_args()

    api = args.api or ("http://localhost:%d" % read_env_port())
    keycloak = args.keycloak.rstrip("/")
    project_url = "%s/v1/projects/%s" % (api, DEMO_PROJECT_ID)

    print("演示链路端到端自检")
    print("  平台 API : %s" % api)
    print("  Keycloak : %s" % keycloak)
    print("  智能体   : %s" % args.base_url)

    # ------------------------------------------------------------ DF-1 取令牌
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
    if not record("DF-1", status == 200 and isinstance(token, str), "取令牌 HTTP %s" % status):
        print("  提示：Keycloak 没起来，或 realm / client / 用户不对"
              "（见 deploy/compose/keycloak/agentvisor-realm.json）")
        return 2

    # ------------------------------------------------------------ DF-2 令牌 claim
    claims = decode_claims(token)
    claim_ok = (
        claims.get("iss") == "%s/realms/agentvisor" % keycloak.replace("127.0.0.1", "localhost")
        or claims.get("iss") == "%s/realms/agentvisor" % keycloak
    )
    record(
        "DF-2",
        bool(claim_ok) and claims.get("aud") == DEMO_AUDIENCE and claims.get("sub") == DEMO_USER_SUB,
        "iss=%s aud=%s sub=%s tenant_id=%s"
        % (claims.get("iss"), claims.get("aud"), claims.get("sub"), claims.get("tenant_id")),
    )
    record(
        "DF-3",
        claims.get("tenant_id") == DEMO_TENANT_ID,
        "tenant_id claim 与演示租户一致（%s）" % DEMO_TENANT_ID,
    )

    auth = {"Authorization": "Bearer %s" % token}

    # ------------------------------------------------------------ DF-4 列智能体
    status, body = request("GET", "%s/agents" % project_url, headers=auth)
    listed = isinstance(body, dict) and isinstance(body.get("data"), dict)
    record(
        "DF-4",
        status == 200 and listed and body["data"].get("code", 0) == 0,
        "列出智能体 HTTP %s（total=%s）"
        % (status, body.get("data", {}).get("total") if listed else "?"),
    )

    # ------------------------------------------------------------ DF-5 注册智能体
    manifest = load_manifest(args.base_url)
    status, body = request(
        "POST",
        "%s/agents/register" % project_url,
        body={"manifest": manifest},
        headers={**auth, "Idempotency-Key": str(uuid.uuid4())},
    )
    data = body.get("data") if isinstance(body, dict) else None
    data = data if isinstance(data, dict) else {}
    registered = status in (200, 201) and body.get("code") == 0 and bool(data.get("agent_id"))
    if not record(
        "DF-5",
        registered,
        "注册智能体 HTTP %s agent_id=%s idempotent=%s"
        % (status, data.get("agent_id"), data.get("idempotent")),
    ):
        print("  失败详情：%s" % json.dumps(body, ensure_ascii=False)[:400])
        return 1
    agent_id = data["agent_id"]
    instance_id = data.get("instance_id")

    # ------------------------------------------------------------ DF-6 入向凭证
    # 入向凭证**不接受** `header` / `secret_ref`（由 Manifest 的 `auth` 决定，
    # 凭证本身只是"一把钥匙"）；传了会被用例层以 `10001` 拒掉。
    status, body = request(
        "POST",
        "%s/agents/%s/credentials" % (project_url, agent_id),
        body={"direction": "inbound", "type": "api_key"},
        headers=auth,
    )
    cred = body.get("data") if isinstance(body, dict) else None
    cred = cred if isinstance(cred, dict) else {}
    agent_key = cred.get("key")
    record(
        "DF-6",
        status == 201 and isinstance(agent_key, str) and agent_key.startswith("ak_"),
        "创建入向凭证 HTTP %s key 前缀=%s"
        % (status, agent_key[:8] if isinstance(agent_key, str) else "无"),
    )
    if not isinstance(agent_key, str):
        return 1

    # ------------------------------------------------------------ DF-7 心跳
    status, body = request(
        "POST",
        "%s/v1/agents/%s/heartbeat" % (api, agent_id),
        body={
            "instance_id": instance_id,
            "status": "healthy",
            "timestamp": "2026-12-18T00:00:00Z",
            "metrics": {"inflight": 0, "qps": 0, "memory_mb": 128, "queue_depth": 0},
        },
        headers={"X-Agent-Key": agent_key},
    )
    hb = body.get("data") if isinstance(body, dict) else None
    hb = hb if isinstance(hb, dict) else {}
    record(
        "DF-7",
        status == 200 and body.get("code") == 0 and hb.get("next_heartbeat_in_sec") is not None,
        "心跳上报 HTTP %s next_heartbeat_in_sec=%s" % (status, hb.get("next_heartbeat_in_sec")),
    )

    # ------------------------------------------------------------ DF-8 出向凭证
    # 出向凭证 = 平台 → 智能体方向的钥匙。演示 Manifest 是 `schema_version=1.0`
    # （**承载式**：`auth` 不带 `secret_ref`），平台调用时取该智能体名下
    # **最新一条 active 出向凭证**注入 `auth.header`——所以这把凭证必须先建好，
    # 否则调用会以 `20003 CREDENTIAL_INVALID`（HTTP 401）失败。
    status, body = request(
        "POST",
        "%s/agents/%s/credentials" % (project_url, agent_id),
        body={"direction": "outbound", "type": "api_key"},
        headers=auth,
    )
    cred = body.get("data") if isinstance(body, dict) else None
    cred = cred if isinstance(cred, dict) else {}
    outbound_key = cred.get("key")
    record(
        "DF-8",
        status == 201 and isinstance(outbound_key, str) and outbound_key.startswith("sk_"),
        "创建出向凭证 HTTP %s key 前缀=%s"
        % (status, outbound_key[:8] if isinstance(outbound_key, str) else "无"),
    )

    # ------------------------------------------------------------ DF-9 同步调用
    # 断言的是**智能体返回值符合自己声明的 `output_schema`**：
    # 平台在调用后按能力声明校验，不符即 `30013 OUTPUT_SCHEMA_VIOLATION`（HTTP 502）。
    status, body = request(
        "POST",
        "%s/agents/%s/invoke" % (project_url, agent_id),
        body={
            "capability": "summarize_clause",
            "input": {"text": "本合同自签署之日起生效，有效期三年。"},
        },
        headers={**auth, "Idempotency-Key": str(uuid.uuid4())},
    )
    data = body.get("data") if isinstance(body, dict) else None
    data = data if isinstance(data, dict) else {}
    result = data.get("result")
    record(
        "DF-9",
        status == 200
        and body.get("code") == 0
        and isinstance(result, str)
        and len(result) > 0,
        "同步调用 HTTP %s code=%s result=%s"
        % (status, body.get("code"), (result or "无")[:24]),
    )
    if status != 200:
        print("  失败详情：%s" % json.dumps(body, ensure_ascii=False)[:400])

    # ------------------------------------------------------------ DF-10 异步任务
    # 异步受理返回 `TaskAccepted`（`task_id` / `status` / `poll_url`），
    # 由平台的任务轮询器（本地在 api 进程内，1 秒一轮）执行到终态。
    status, body = request(
        "POST",
        "%s/agents/%s/invoke" % (project_url, agent_id),
        body={
            "capability": "review_contract",
            "input": {"text": "本合同自签署之日起生效，有效期三年。"},
            "options": {"async": True, "timeout_ms": 30000},
        },
        headers={**auth, "Idempotency-Key": str(uuid.uuid4())},
    )
    data = body.get("data") if isinstance(body, dict) else None
    data = data if isinstance(data, dict) else {}
    task_id = data.get("task_id")
    record(
        "DF-10",
        status == 200 and body.get("code") == 0 and isinstance(task_id, str),
        "异步受理 HTTP %s task_id=%s" % (status, task_id),
    )

    # 轮询到终态（`pending` / `running` → `succeeded` / `failed` / `timeout` / `canceled`）
    final = {}
    for _ in range(30):
        if not isinstance(task_id, str):
            break
        time.sleep(1)
        status, body = request(
            "GET",
            "%s/v1/tasks/%s" % (api, task_id),
            headers=auth,
        )
        final = body.get("data") if isinstance(body, dict) else None
        final = final if isinstance(final, dict) else {}
        if final.get("status") in ("succeeded", "failed", "timeout", "canceled"):
            break
    issues = (final.get("result") or {}).get("issues") if isinstance(final.get("result"), dict) else None
    record(
        "DF-11",
        final.get("status") == "succeeded" and isinstance(issues, list),
        "异步任务终态 status=%s issues=%s"
        % (final.get("status"), ("%d 项" % len(issues)) if isinstance(issues, list) else "无"),
    )

    # ------------------------------------------------------------ 汇总
    failures = [item for item in RESULTS if not item[1]]
    print("")
    if failures:
        print("演示链路自检：%d 项失败（检查 %d 项）" % (len(failures), len(RESULTS)))
        for rule, _, message in failures:
            print("  FAIL  %s  %s" % (rule, message))
        return 1
    print("演示链路自检：全部通过（%d 项）" % len(RESULTS))
    return 0


if __name__ == "__main__":
    sys.exit(main())
