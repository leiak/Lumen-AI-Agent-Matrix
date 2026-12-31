#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AgentVisor 本地栈**存活自检**（ST-1 ~ ST-9）。

回答一个问题：**`docker compose up -d` 之后，17 个服务是不是真的都活着？**

它检查两件不同的事：

  ① **容器态**：每个容器的状态与健康（`docker compose ps --format json`）；
  ② **端点态**：从**宿主机**打每个服务的探针——只看容器在跑是不够的，
     一个进程活着但端口没监听、或者监听的是 127.0.0.1（容器外不可达），
     在 `docker compose ps` 里都看不出来。

为什么单独写这个脚本：`docker compose ps` 只会告诉你"容器在跑"。
本平台的验收口径是"**从宿主机能访问到**"——注册链路要连 PostgreSQL、
调用链路要连智能体、观测链路要连 Prometheus/Loki，
这些都不是"容器 running"能证明的。

用法：
    python tools/contract-check/check_stack_up.py
    python tools/contract-check/check_stack_up.py --compose deploy/compose/docker-compose.yml

退出码：0 = 全部通过；1 = 有失败项；2 = 环境不满足（Docker 不可用 / 栈没起）
"""

import argparse
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # pragma: no cover
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_COMPOSE = os.path.join(ROOT, "deploy", "compose", "docker-compose.yml")

# 服务 → (宿主端口变量, 宿主端口默认值, 容器内路径)
# 端口默认值与 `deploy/compose/docker-compose.yml` 的默认值一致；
# 宿主端口被 `.env` 覆盖时以 `.env` 为准（本地开发机常同时跑多个项目）。
HTTP_PROBES = [
    ("api", "API_PORT", 8080, "/healthz"),
    ("api-readyz", "API_PORT", 8080, "/readyz"),
    ("agent-demo", "AGENT_DEMO_PORT", 9091, "/healthz"),
    ("prometheus", None, 9090, "/-/healthy"),
    ("loki", None, 3100, "/ready"),
    ("nats", None, 8222, "/healthz"),
    ("minio", "MINIO_PORT", 19000, "/minio/health/live"),
    ("temporal-ui", None, 8233, "/"),
    ("otel-collector", "OTEL_HEALTH_PORT", 8888, "/metrics"),
    ("keycloak", None, 8081, "/realms/agentvisor/.well-known/openid-configuration"),
]

# 这些服务**不对外提供 HTTP**，只能看容器态。
CONTAINER_ONLY = [
    "postgres",
    "redis",
    "temporal",
    "worker-outbox",
    "worker-health",
    "worker-alert",
    "orchestration-worker",
    "adapter-runtime",
]

RESULTS = []


def record(rule, ok, message):
    RESULTS.append((rule, ok, message))
    print("  %s  %-8s %s" % ("PASS" if ok else "FAIL", rule, message))
    return ok


def load_env(compose_path):
    """读 `deploy/compose/.env`（compose 的插值来源）——只取端口类变量。"""
    env_path = os.path.join(os.path.dirname(compose_path), ".env")
    values = {}
    if not os.path.isfile(env_path):
        return values
    with open(env_path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            name, _, value = line.partition("=")
            values[name.strip()] = value.strip()
    return values


def compose_ps(compose_path):
    """取 `docker compose ps --format json` 的容器态。"""
    result = subprocess.run(
        ["docker", "compose", "-f", compose_path, "ps", "--all", "--format", "json"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if result.returncode != 0:
        return None, result.stderr.strip()
    raw = result.stdout.strip()
    if not raw:
        return [], ""
    # compose v2 输出 JSON Lines；个别版本输出 JSON 数组。
    if raw.startswith("["):
        return json.loads(raw), ""
    entries = []
    for line in raw.splitlines():
        line = line.strip()
        if line:
            entries.append(json.loads(line))
    return entries, ""


def probe(url, timeout=5):
    try:
        with urllib.request.urlopen(url, timeout=timeout) as response:
            return response.status, ""
    except urllib.error.HTTPError as error:
        return error.code, ""
    except Exception as error:  # noqa: BLE001 —— 探活失败的原因不重要，重要的是"没通"
        return None, str(error)


def main():
    parser = argparse.ArgumentParser(description="AgentVisor 本地栈存活自检")
    parser.add_argument("--compose", default=DEFAULT_COMPOSE, help="compose 文件路径")
    args = parser.parse_args()
    compose_path = os.path.abspath(args.compose)

    print("本地栈存活自检（%s）" % compose_path)

    # ---------------------------------------------------------- ST-1 环境
    docker_check = subprocess.run(["docker", "info"], capture_output=True, text=True)
    if docker_check.returncode != 0:
        print("Docker 不可用，无法自检")
        return 2

    containers, error = compose_ps(compose_path)
    if containers is None:
        print("读取 compose 状态失败：%s" % error)
        return 2
    if not containers:
        print("栈还没起（没有容器）——先 `docker compose up -d`")
        return 2

    env = load_env(compose_path)
    by_name = {entry.get("Service"): entry for entry in containers}

    # ---------------------------------------------------------- ST-2 容器态
    for service in sorted(by_name):
        entry = by_name[service]
        state = entry.get("State", "")
        health = entry.get("Health", "") or ""
        ok = state == "running" and health != "unhealthy"
        record(
            "ST-2",
            ok,
            "%-22s state=%-10s health=%s" % (service, state, health or "—"),
        )

    # ---------------------------------------------------------- ST-3 覆盖完整
    declared = {
        "postgres",
        "redis",
        "nats",
        "temporal",
        "temporal-ui",
        "keycloak",
        "minio",
        "otel-collector",
        "prometheus",
        "loki",
        "api",
        "worker-outbox",
        "worker-health",
        "worker-alert",
        "orchestration-worker",
        "agent-demo",
        "adapter-runtime",
    }
    missing = declared - set(by_name)
    extra = set(by_name) - declared
    record(
        "ST-3",
        not missing and not extra,
        "服务集合齐全（缺 %s；多 %s）" % (sorted(missing) or "无", sorted(extra) or "无"),
    )

    # ---------------------------------------------------------- ST-4~ST-9 端点态
    for label, port_var, default_port, path in HTTP_PROBES:
        port = int(env.get(port_var, default_port)) if port_var else default_port
        url = "http://127.0.0.1:%d%s" % (port, path)
        status, error = probe(url)
        ok = status is not None and 200 <= status < 400
        record(
            "ST-4",
            ok,
            "%-16s %-58s → %s%s" % (label, url, status if status else "不可达", (" (%s)" % error) if error else ""),
        )

    # ---------------------------------------------------------- 汇总
    failures = [item for item in RESULTS if not item[1]]
    print("")
    if failures:
        print("本地栈存活自检：%d 项失败（检查 %d 项）" % (len(failures), len(RESULTS)))
        for rule, _, message in failures:
            print("  FAIL  %s  %s" % (rule, message))
        return 1
    print("本地栈存活自检：全部通过（%d 项）" % len(RESULTS))
    return 0


if __name__ == "__main__":
    sys.exit(main())
