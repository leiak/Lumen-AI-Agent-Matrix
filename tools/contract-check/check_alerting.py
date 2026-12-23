#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AgentVisor **告警管理的实栈端到端自检**（AL-1 ~ AL-23）。

回答的问题：**栈起来了之后，文档里写的告警契约真的成立吗？**

本脚本覆盖 M3 告警的六个端点：

| 端点                                                    | 契约出处                                  |
| ------------------------------------------------------- | ----------------------------------------- |
| `GET    /v1/projects/{project_id}/alert-rules`           | `listAlertRules` / `alert_rule:read`      |
| `POST   /v1/projects/{project_id}/alert-rules`           | `createAlertRule` / `alert_rule:write`    |
| `PATCH  /v1/projects/{project_id}/alert-rules/{rule_id}` | `updateAlertRule` / `alert_rule:write`    |
| `DELETE /v1/projects/{project_id}/alert-rules/{rule_id}` | `deleteAlertRule` / `alert_rule:delete`   |
| `GET    /v1/projects/{project_id}/alerts`                | `listAlerts` / `alert:read`               |
| `POST   /v1/alerts/{alert_id}/ack`                       | `ackAlert` / `alert:ack`（**C 类路径**）  |

它和 `check_observability_read.py` 分工不同：

- `check_observability_read.py`：读侧**读得对不对**（数据范围、分页、审计投影）；
- 本脚本：告警**写得出、认得出、终结不了**（`expr` 平台预置、ack 幂等、终态不可复活）。

## 为什么要有这个脚本

告警链路的契约最容易"单测全绿、实栈不对"：

1. **`expr` 只能平台预置**（R-07）：请求体里带 `expr` 必须被拒——实栈才知道
   "预置"这件事真的发生在**落库前**，而不是落库后被人改掉。
2. **ack 幂等**（R-23）：重复确认必须**不覆盖第一个接手的人**、**不重复写审计**。
   这两条都写在 SQL 的 `COALESCE` 里，单测看不见。
3. **终态不可复活**（R-22）：`resolved` 的告警再 ack 必须 409，不能改回 `acked`。
4. **C 类路径的 404 / 403 不能互相掩盖**（AI-02 / R-25）：ack 的路径里没有
   `project_id`，归属项目靠**服务端反查**——反查顺序错了就会变成
   "查不到 = 没权限"。
5. **告警引擎还没有**（OI-06）：实例是**引擎**产的，而引擎属于后续切片。
   所以本脚本用 `psql` 直接造实例作为夹具——**只造夹具，不造结论**。

## 前置条件

1. `docker compose -f deploy/compose/docker-compose.yml up -d` 已执行；
2. 已建库并执行 `docs/data/migrations/0001_baseline.sql`；
3. 已执行 `docs/data/local-dev-seed.sql`（演示租户 / 项目 / 成员）。

## 副作用（本地开发可接受）

- 每次运行新建 **1 条告警规则**（跑完删除）与 **2 条告警实例**（跑完删除）；
- AL-20 会临时把演示成员的 `project_members.role` 改成 `viewer`，
  **在 AL-20 本条之内就改回** `project_owner`（不等到整轮跑完）——
  因为 AL-21 要删规则、用的是 `alert_rule:delete` 权限点，而 `viewer` 没有这个点，
  角色泄漏到下一条会让 AL-21 以 403 收场。

## 用法

    python tools/contract-check/check_alerting.py
    python tools/contract-check/check_alerting.py --api http://localhost:18080

退出码：0 = 全部通过；1 = 有失败项；2 = 环境不满足（栈没起 / seed 没做）
"""

import argparse
import json
import os
import secrets
import subprocess
import sys
import time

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
    read_env_port,
    request,
)

# 契约里的错误码（与 `docs/contracts/error-codes.yaml` 一致）。
CODE_SUCCESS = 0
CODE_INVALID_PARAM = 10001
CODE_NOT_FOUND = 10004
CODE_CONFLICT = 10005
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


def details_of(body):
    """取 `details`（失败包络才有）。"""
    details = body.get("details") if isinstance(body, dict) else None
    return details if isinstance(details, dict) else {}


def main():
    parser = argparse.ArgumentParser(description="AgentVisor 告警管理实栈自检")
    parser.add_argument("--api", default=None, help="平台 API 基地址（默认读 .env 的 API_PORT）")
    parser.add_argument("--keycloak", default="http://localhost:8081", help="Keycloak 基地址")
    parser.add_argument(
        "--postgres-container",
        default=DEFAULT_POSTGRES_CONTAINER,
        help="Postgres 容器名（需要直接写库造告警实例夹具）",
    )
    args = parser.parse_args()

    api = args.api or ("http://localhost:%d" % read_env_port())
    keycloak = args.keycloak.rstrip("/")
    project_url = "%s/v1/projects/%s" % (api, DEMO_PROJECT_ID)
    rules_url = "%s/alert-rules" % project_url
    alerts_url = "%s/alerts" % project_url

    print("告警管理实栈自检")
    print("  平台 API : %s" % api)
    print("  Keycloak : %s" % keycloak)

    # ------------------------------------------------------------ AL-1 取令牌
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
    if not record("AL-1", status == 200 and isinstance(token, str), "取令牌 HTTP %s" % status):
        print("  提示：Keycloak 没起来，或 realm / client / 用户不对"
              "（见 deploy/compose/keycloak/agentvisor-realm.json）")
        return 2

    auth = {"Authorization": "Bearer %s" % token}

    # ------------------------------------------------- AL-2 创建规则（201）
    rule_body = {
        "name": "实栈自检-错误率",
        "target_type": "project",
        "metric": "error_rate",
        "operator": "gt",
        "threshold": 0.05,
        "window_sec": 300,
        "severity": "warning",
        "channels": ["console"],
    }
    status, body = request("POST", rules_url, body=rule_body, headers=auth)
    payload = data_of(body)
    rule_id = payload.get("id")
    record(
        "AL-2",
        status == 201
        and body.get("code") == CODE_SUCCESS
        and isinstance(rule_id, str)
        and rule_id.startswith("alr_"),
        "创建规则 HTTP %s rule_id=%s" % (status, rule_id),
    )
    if not isinstance(rule_id, str):
        print("  失败详情：%s" % json.dumps(body, ensure_ascii=False)[:400])
        return 1

    # --------------------------------------------- AL-3 `expr` 平台预置（R-07）
    expr = payload.get("expr")
    record(
        "AL-3",
        isinstance(expr, str) and "[WINDOW]" not in expr and "[5m]" in expr,
        "响应里的 expr 已预置且窗口已展开（%s）" % (str(expr)[:60] + "…" if expr else "缺失"),
    )

    # ------------------------------------- AL-4 请求体带 `expr` → 400（R-07）
    status, body = request(
        "POST", rules_url, body={**rule_body, "expr": 'up{job="x"}'}, headers=auth
    )
    details = details_of(body)
    record(
        "AL-4",
        status == 400
        and body.get("code") == CODE_INVALID_PARAM
        and details.get("field") == "expr",
        "请求体带 expr HTTP %s code=%s field=%s"
        % (status, body.get("code"), details.get("field")),
    )

    # --------------------------------- AL-5 未知请求体字段 → 400（CT-31）
    status, body = request("POST", rules_url, body={**rule_body, "foo": "bar"}, headers=auth)
    details = details_of(body)
    record(
        "AL-5",
        status == 400 and body.get("code") == CODE_INVALID_PARAM and details.get("field") == "foo",
        "未知请求体字段 HTTP %s code=%s field=%s"
        % (status, body.get("code"), details.get("field")),
    )

    # ------------------------------------- AL-6 非法枚举 → 400（CT-31）
    status, body = request(
        "POST", rules_url, body={**rule_body, "metric": "cpu_usage"}, headers=auth
    )
    details = details_of(body)
    record(
        "AL-6",
        status == 400 and body.get("code") == CODE_INVALID_PARAM and details.get("field") == "metric",
        "非法 metric HTTP %s code=%s field=%s"
        % (status, body.get("code"), details.get("field")),
    )

    # ------------------------------------------- AL-7 规则列表（200）
    status, body = request("GET", rules_url, headers=auth)
    payload = data_of(body)
    items = payload.get("items") if isinstance(payload.get("items"), list) else []
    record(
        "AL-7",
        status == 200
        and body.get("code") == CODE_SUCCESS
        and envelope_ok(body)
        and any(item.get("id") == rule_id for item in items),
        "规则列表 HTTP %s items=%d total=%s" % (status, len(items), payload.get("total")),
    )
    record(
        "AL-8",
        payload.get("page") == 1
        and payload.get("page_size") == 20
        and isinstance(payload.get("total"), int)
        and isinstance(payload.get("has_next"), bool),
        "分页元数据齐（page/page_size/total/has_next）",
    )

    # ------------------------------- AL-9 未知查询参数 → 400（CT-31）
    status, body = request("GET", "%s?whoami=1" % rules_url, headers=auth)
    details = details_of(body)
    record(
        "AL-9",
        status == 400 and body.get("code") == CODE_INVALID_PARAM and details.get("field") == "whoami",
        "未知查询参数 HTTP %s code=%s field=%s"
        % (status, body.get("code"), details.get("field")),
    )

    # ------------------------------------------------- AL-10 更新规则（200）
    status, body = request(
        "PATCH",
        "%s/%s" % (rules_url, rule_id),
        body={**rule_body, "severity": "critical", "metric": "qps", "threshold": 100},
        headers=auth,
    )
    payload = data_of(body)
    updated_expr = payload.get("expr")
    record(
        "AL-10",
        status == 200
        and payload.get("severity") == "critical"
        and isinstance(updated_expr, str)
        and "[WINDOW]" not in updated_expr,
        "更新规则 HTTP %s severity=%s expr 已换模板" % (status, payload.get("severity")),
    )

    # ------------------------------------ AL-11 告警实例夹具（引擎未实现）
    #
    # 告警实例由**告警引擎**产出，而引擎属于后续切片（OI-06）。
    # 这里直接写库造夹具——只造数据，不造结论。
    firing_alert_id = "alt_%s" % ulid()
    resolved_alert_id = "alt_%s" % ulid()
    try:
        psql(
            "INSERT INTO alerts "
            "(id, tenant_id, project_id, rule_id, target_type, target_id, severity, status, "
            " message, metric_value, started_at, resolved_at) "
            "VALUES ('%s', '%s', '%s', '%s', 'project', NULL, 'warning', 'firing', "
            "'实栈自检夹具', 0.09, now(), NULL), "
            "('%s', '%s', '%s', '%s', 'project', NULL, 'warning', 'resolved', "
            "'实栈自检夹具-已恢复', 0.01, now(), now())"
            % (
                firing_alert_id,
                DEMO_TENANT_ID,
                DEMO_PROJECT_ID,
                rule_id,
                resolved_alert_id,
                DEMO_TENANT_ID,
                DEMO_PROJECT_ID,
                rule_id,
            ),
            args.postgres_container,
        )
        record("AL-11", True, "插入告警实例夹具 %s / %s" % (firing_alert_id, resolved_alert_id))
    except Exception as error:  # pragma: no cover - 环境异常
        record("AL-11", False, "插入告警实例夹具失败：%s" % error)
        return 1

    try:
        # ------------------------------------- AL-12 告警实例列表（200）
        status, body = request("GET", alerts_url, headers=auth)
        payload = data_of(body)
        items = payload.get("items") if isinstance(payload.get("items"), list) else []
        record(
            "AL-12",
            status == 200
            and body.get("code") == CODE_SUCCESS
            and any(item.get("id") == firing_alert_id for item in items),
            "告警实例列表 HTTP %s items=%d total=%s" % (status, len(items), payload.get("total")),
        )

        # -------------------------------- AL-13 列表过滤（status=firing）
        status, body = request("GET", "%s?status=firing" % alerts_url, headers=auth)
        payload = data_of(body)
        items = payload.get("items") if isinstance(payload.get("items"), list) else []
        record(
            "AL-13",
            status == 200
            and all(item.get("status") == "firing" for item in items)
            and any(item.get("id") == firing_alert_id for item in items),
            "按 status=firing 过滤 HTTP %s items=%d" % (status, len(items)),
        )

        # ------------------------------- AL-14 非法枚举 → 400（CT-31）
        status, body = request("GET", "%s?status=unknown" % alerts_url, headers=auth)
        details = details_of(body)
        record(
            "AL-14",
            status == 400
            and body.get("code") == CODE_INVALID_PARAM
            and details.get("field") == "status",
            "非法 status HTTP %s code=%s field=%s"
            % (status, body.get("code"), details.get("field")),
        )

        # ------------------------------------------------- AL-15 ack（200）
        status, body = request("POST", "%s/v1/alerts/%s/ack" % (api, firing_alert_id), headers=auth)
        payload = data_of(body)
        record(
            "AL-15",
            status == 200
            and body.get("code") == CODE_SUCCESS
            and payload.get("status") == "acked"
            and payload.get("ack_by") == DEMO_USER_SUB,
            "ack HTTP %s status=%s ack_by=%s"
            % (status, payload.get("status"), payload.get("ack_by")),
        )

        # --------------------- AL-16 ack 幂等：不覆盖第一个接手的人（R-23）
        status, body = request("POST", "%s/v1/alerts/%s/ack" % (api, firing_alert_id), headers=auth)
        payload = data_of(body)
        row = psql(
            "SELECT ack_by FROM alerts WHERE id = '%s'" % firing_alert_id,
            args.postgres_container,
        )
        record(
            "AL-16",
            status == 200 and payload.get("status") == "acked" and row.strip() == DEMO_USER_SUB,
            "重复 ack HTTP %s ack_by=%s（第一个接手的人保留）" % (status, row.strip()),
        )

        # ------------- AL-17 ack 只写一条审计（幂等不重复写审计，R-41）
        count = psql(
            "SELECT count(*) FROM audit_events WHERE tenant_id = '%s' "
            "AND resource_id = '%s' AND action = 'alert.ack'" % (DEMO_TENANT_ID, firing_alert_id),
            args.postgres_container,
        )
        record(
            "AL-17",
            count.strip() == "1",
            "alert.ack 审计条数=%s（重复 ack 不再写审计）" % count.strip(),
        )

        # --------------------- AL-18 终态不可复活：resolved 再 ack → 409
        status, body = request(
            "POST", "%s/v1/alerts/%s/ack" % (api, resolved_alert_id), headers=auth
        )
        record(
            "AL-18",
            status == 409 and body.get("code") == CODE_CONFLICT,
            "对 resolved 告警 ack HTTP %s code=%s" % (status, body.get("code")),
        )

        # ------------------------------- AL-19 未知告警 → 404（不是 403）
        status, body = request("POST", "%s/v1/alerts/alt_%s/ack" % (api, ulid()), headers=auth)
        record(
            "AL-19",
            status == 404 and body.get("code") == CODE_NOT_FOUND,
            "未知告警 ack HTTP %s code=%s" % (status, body.get("code")),
        )

        # ------------------------------- AL-20 角色边界：viewer 不能 ack
        #
        # 必须**在夹具还在的时候**做：ack 是 C 类路径，归属反查发生在鉴权
        # **之前**——夹具一旦没了，反查先返回 404，压根走不到权限判定。
        #
        # 角色**必须在本条结束前就还原**：AL-21 要删规则，用的是
        # `alert_rule:delete` 权限点，而 `viewer` **没有**这个权限点——
        # 不还原的话 AL-21 会以 403 收场，把一个**权限矩阵的假象**
        # 留给下一个读结果的人。
        al20_ok = False
        al20_msg = "角色边界检查未执行"
        try:
            psql(
                "UPDATE project_members SET role = 'viewer' "
                "WHERE user_id = '%s' AND project_id = '%s'" % (DEMO_USER_SUB, DEMO_PROJECT_ID),
                args.postgres_container,
            )
            status, body = request(
                "POST", "%s/v1/alerts/%s/ack" % (api, firing_alert_id), headers=auth
            )
            details = details_of(body)
            al20_ok = (
                status == 403
                and body.get("code") == CODE_ROLE_FORBIDDEN
                and details.get("required_action") == "alert:ack"
            )
            al20_msg = "viewer 角色 ack HTTP %s code=%s required_action=%s" % (
                status,
                body.get("code"),
                details.get("required_action"),
            )
        except Exception as error:  # pragma: no cover
            al20_msg = "角色边界检查异常：%s" % error
        finally:
            try:
                psql(
                    "UPDATE project_members SET role = 'project_owner' "
                    "WHERE user_id = '%s' AND project_id = '%s'" % (DEMO_USER_SUB, DEMO_PROJECT_ID),
                    args.postgres_container,
                )
            except Exception as error:  # pragma: no cover
                al20_ok = False
                al20_msg += "；角色还原失败：%s" % error
        record("AL-20", al20_ok, al20_msg)

        # --------------------------------------------- AL-21 删除规则（200）
        status, body = request("DELETE", "%s/%s" % (rules_url, rule_id), headers=auth)
        payload = data_of(body)
        record(
            "AL-21",
            status == 200
            and payload.get("rule_id") == rule_id
            and isinstance(payload.get("cascade"), int),
            "删除规则 HTTP %s rule_id=%s cascade=%s"
            % (status, payload.get("rule_id"), payload.get("cascade")),
        )
    finally:
        # 还原：角色必须恢复，夹具必须删除——否则会污染本地开发环境。
        try:
            psql(
                "UPDATE project_members SET role = 'project_owner' "
                "WHERE user_id = '%s' AND project_id = '%s'" % (DEMO_USER_SUB, DEMO_PROJECT_ID),
                args.postgres_container,
            )
            psql(
                "DELETE FROM alerts WHERE id IN ('%s', '%s')" % (firing_alert_id, resolved_alert_id),
                args.postgres_container,
            )
            psql("DELETE FROM alert_rules WHERE id = '%s'" % rule_id, args.postgres_container)
            print("  ----  已还原演示成员角色并删除夹具")
        except Exception as error:  # pragma: no cover
            print("  警告：还原失败（%s）——请手工清理" % error)

    # --------------------------------------------- AL-22 无令牌 → 401
    status, body = request("GET", rules_url)
    record(
        "AL-22",
        status == 401 and body.get("code") == CODE_UNAUTHENTICATED,
        "无令牌 HTTP %s code=%s" % (status, body.get("code")),
    )

    # ------------------------------------- AL-23 删除不存在的规则 → 404
    status, body = request("DELETE", "%s/alr_%s" % (rules_url, ulid()), headers=auth)
    record(
        "AL-23",
        status == 404 and body.get("code") == CODE_NOT_FOUND,
        "删除不存在的规则 HTTP %s code=%s" % (status, body.get("code")),
    )

    # ------------------------------------------------------------ 汇总
    failures = [item for item in RESULTS if not item[1]]
    print("")
    if failures:
        print("告警管理自检：%d 项失败（检查 %d 项）" % (len(failures), len(RESULTS)))
        for rule, _, message in failures:
            print("  FAIL  %-6s %s" % (rule, message))
        return 1
    print("告警管理自检：全部通过（%d 项）" % len(RESULTS))
    return 0


if __name__ == "__main__":
    sys.exit(main())
