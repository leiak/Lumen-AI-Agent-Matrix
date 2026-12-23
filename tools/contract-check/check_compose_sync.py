#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AgentVisor 本地编排一致性校验（CS-1 ~ CS-5）

从 `deploy/compose/docker-compose.yml`（**可执行产物**）与
`docs/engineering/local-dev.md` §1（**服务清单**）双向对账：

  CS-1  compose 的服务集合 == local-dev §1 服务清单（逐项一致，无多无少）
  CS-2  每个平台服务的 `build.dockerfile` 指向**仓库内真实存在**的文件
  CS-3  每个带 `build` 的服务对应一个真实 `apps/<app>` 目录（ES-01）
  CS-4  `.env.example` 的变量名 ⊆ config-env.md 登记的变量名 ∪ 编排层白名单
  CS-5  健康检查只使用平台的运维端点 `/healthz` / `/readyz`
  CS-6  **现行文档里写的服务计数**（总服务数 / 有状态依赖数 / 平台进程数）
        == compose 的**实际**计数（由 compose 推导：带 `build` 的服务 = 平台进程）

为什么需要它：local-dev.md 曾把 compose 内容**内联复制**在文档里，
文档副本与实际编排文件各改各的；改成"文件是真源 + 文档引用"之后，
两者之间的对应关系必须由机器守住，否则"文档写了 15 个服务、
编排里只有 14 个"这类漂移会重新长出来。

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
COMPOSE = os.path.join(ROOT, "deploy", "compose", "docker-compose.yml")
ENV_EXAMPLE = os.path.join(ROOT, "deploy", "compose", ".env.example")
LOCAL_DEV = os.path.join(ROOT, "docs", "engineering", "local-dev.md")
CONFIG_ENV = os.path.join(ROOT, "docs", "operations", "config-env.md")

# 编排层变量：容器镜像自身的约定，**不属于**平台进程环境变量清单
COMPOSE_LAYER_VARS = {
    "POSTGRES_PASSWORD",
    "MINIO_ROOT_USER",
    "MINIO_ROOT_PASSWORD",
    "KEYCLOAK_ADMIN",
    "KEYCLOAK_ADMIN_PASSWORD",
    # 宿主端口覆盖（只改宿主侧；容器内端口不动）
    "API_PORT",
    "AGENT_DEMO_PORT",
    "MINIO_PORT",
    "MINIO_CONSOLE_PORT",
    "OTEL_GRPC_PORT",
    "OTEL_HTTP_PORT",
    "OTEL_HEALTH_PORT",
    # 镜像覆盖（受限网络环境）
    "MINIO_IMAGE",
}

# 平台唯一的运维探针路径（deployment-topology §3）
PROBE_PATHS = ("/healthz", "/readyz")

# CS-6 适用范围：**现行**文档（描述"现在的本地形态"）。
# 不含 VERIFICATION.md —— 它是**历史记录**，记载的是当时口径，不该被现状回溯改写。
CURRENT_STATE_DOCS = (
    ("local-dev.md", os.path.join("docs", "engineering", "local-dev.md")),
    ("deployment-topology.md", os.path.join("docs", "engineering", "deployment-topology.md")),
    ("engineering-standards.md", os.path.join("docs", "engineering", "engineering-standards.md")),
)

# 计数句式：只认"数字 + 个服务 / 有状态依赖 / 平台进程"
COUNT_PATTERNS = (
    (re.compile(r"(\d+)\s*个服务"), "total"),
    (re.compile(r"(\d+)\s*个有状态依赖"), "deps"),
    (re.compile(r"(\d+)\s*依赖"), "deps"),
    (re.compile(r"(\d+)\s*个平台进程"), "platform"),
)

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


def local_dev_services():
    """从 local-dev.md §1 的服务清单表里取服务名（第一列的反引号内容）。"""
    text = read(LOCAL_DEV)
    start = text.index("## 1. 服务清单")
    end = text.index("## 2. `docker-compose.yml`")
    section = text[start:end]
    names = []
    for line in section.splitlines():
        match = re.match(r"^\|\s*`([a-z0-9-]+)`\s*\|", line)
        if match:
            names.append(match.group(1))
    return names


def registered_env_vars():
    """从 config-env.md 的变量表里取出登记过的变量名。"""
    text = read(CONFIG_ENV)
    names = set()
    for line in text.splitlines():
        if not line.startswith("|"):
            continue
        cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
        if not cells:
            continue
        match = re.match(r"^`([A-Z][A-Z0-9_]*)`", cells[0])
        if match:
            names.add(match.group(1))
    return names


def main():
    with open(COMPOSE, encoding="utf-8") as handle:
        compose = yaml.safe_load(handle)
    services = compose.get("services") or {}

    # -------------------------------------------------------------- CS-1
    doc_names = local_dev_services()
    compose_names = sorted(services.keys())
    check(
        "CS-1",
        sorted(doc_names) == compose_names,
        "服务清单与 compose 不一致："
        "文档独有=%s，compose 独有=%s"
        % (sorted(set(doc_names) - set(compose_names)), sorted(set(compose_names) - set(doc_names))),
    )
    check("CS-1", len(doc_names) == len(set(doc_names)), "§1 服务清单存在重名行")

    # -------------------------------------------------------------- CS-2 / CS-3
    for name, spec in services.items():
        build = spec.get("build")
        if not build:
            continue
        dockerfile = build.get("dockerfile")
        check("CS-2", bool(dockerfile), "%s 声明了 build 却没有 dockerfile 路径" % name)
        if not dockerfile:
            continue
        path = os.path.join(ROOT, dockerfile)
        check("CS-2", os.path.isfile(path), "%s 的 dockerfile 不存在：%s" % (name, dockerfile))
        check(
            "CS-2",
            dockerfile.startswith("apps/"),
            "%s 的 dockerfile 必须位于 apps/<app>/ 下（ES-01）：%s" % (name, dockerfile),
        )
        app = dockerfile.split("/")[1] if dockerfile.startswith("apps/") else ""
        check(
            "CS-3",
            os.path.isdir(os.path.join(ROOT, "apps", app)),
            "%s 指向的 apps/%s 目录不存在" % (name, app),
        )
        image = spec.get("image", "")
        check(
            "CS-2",
            image.startswith("agentvisor-") and image.endswith(":dev"),
            "%s 的本地镜像 tag 不符合 agentvisor-<name>:dev 约定：%s" % (name, image),
        )

    # 每个 apps/ 目录都要有 Dockerfile（ES-01）
    apps_dir = os.path.join(ROOT, "apps")
    if os.path.isdir(apps_dir):
        for app in sorted(os.listdir(apps_dir)):
            app_path = os.path.join(apps_dir, app)
            if not os.path.isdir(app_path):
                continue
            check(
                "CS-3",
                os.path.isfile(os.path.join(app_path, "Dockerfile")),
                "apps/%s 缺少 Dockerfile（ES-01）" % app,
            )

    # -------------------------------------------------------------- CS-4
    known = registered_env_vars() | COMPOSE_LAYER_VARS
    unknown = []
    for line in read(ENV_EXAMPLE).splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name = line.split("=", 1)[0].strip()
        if name and name not in known:
            unknown.append(name)
    check(
        "CS-4",
        not unknown,
        ".env.example 出现未在 config-env.md 登记的变量：%s" % ", ".join(unknown),
    )

    # -------------------------------------------------------------- CS-5
    # 只约束**平台进程**（带 build 的服务）：中间件用自己的原生健康端点，
    # 平台进程只能暴露 /healthz 与 /readyz（deployment-topology §3）。
    for name, spec in services.items():
        if not spec.get("build"):
            continue
        health = spec.get("healthcheck") or {}
        test = " ".join(str(item) for item in (health.get("test") or []))
        if not test:
            continue
        paths = []
        for url in re.findall(r"https?://[^\s\"']+", test):
            without_scheme = url.split("://", 1)[1]
            slash = without_scheme.find("/")
            paths.append(without_scheme[slash:] if slash >= 0 else "/")
        bad = [p for p in paths if p not in PROBE_PATHS]
        check(
            "CS-5",
            not bad,
            "%s 的健康检查使用了非运维端点路径：%s（只允许 %s）"
            % (name, ", ".join(bad), " / ".join(PROBE_PATHS)),
        )

    # -------------------------------------------------------------- CS-6
    # 「文档写了 16 个服务、compose 其实只有 15 个」这类漂移，光靠**集合**对账抓不到：
    # CS-1 比的是服务**名字**，散文里的**计数**没人管。
    # 本轮实测就撞上过一次——两份现行文档仍写着 16（10 + 5 写成了 11 + 5）。
    # 口径：**带 build 的服务 = 平台进程**，其余 = 有状态依赖（中间件）。
    platform = [name for name, spec in services.items() if spec.get("build")]
    deps = [name for name in services if name not in platform]
    expected = {"total": len(services), "deps": len(deps), "platform": len(platform)}
    for label, rel in CURRENT_STATE_DOCS:
        path = os.path.join(ROOT, rel)
        if not os.path.isfile(path):
            check("CS-6", False, "%s 不存在：%s" % (label, rel))
            continue
        for lineno, line in enumerate(read(path).splitlines(), 1):
            # 只看描述**本地 / compose** 的句子：生产形态的服务数不在本检查口径内
            if ("本地" not in line) and ("compose" not in line):
                continue
            for pattern, kind in COUNT_PATTERNS:
                for match in pattern.finditer(line):
                    value = int(match.group(1))
                    check(
                        "CS-6",
                        value == expected[kind],
                        "%s:%d 的服务计数与 compose 不一致：写了 %d 个%s，compose 实际 %d 个"
                        % (label, lineno, value, {"total": "服务", "deps": "有状态依赖", "platform": "平台进程"}[kind], expected[kind]),
                    )

    # -------------------------------------------------------------- 汇总
    if FAILURES:
        print("compose 一致性校验：%d 项失败（检查 %d 项）" % (len(FAILURES), CHECKS))
        for item in FAILURES:
            print("  FAIL  " + item)
        return 1
    print("compose 一致性校验：通过 %d 项检查" % CHECKS)
    print(
        "  服务 %d 个（compose 与 §1 一致）= %d 有状态依赖 + %d 平台进程"
        % (len(compose_names), len(deps), len(platform))
    )
    print("  现行文档里的服务计数与 compose 一致")
    print("  .env.example 变量全部在 config-env.md 登记")
    return 0


if __name__ == "__main__":
    sys.exit(main())
