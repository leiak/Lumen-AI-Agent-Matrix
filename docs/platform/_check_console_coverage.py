#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
控制台视图字段契约覆盖率校验（CI 门禁）。

校验三件事：
  1) 反向覆盖率：从 openapi.yaml 的 responses 出发，传递闭包收集全部响应可达
     schema 的叶字段，统计其中有多少在 console-views.md 里有展示位置。
     判据：>= 95%
  2) 正向覆盖率：console-views.md 中引用的 `data.xxx` 字段路径，其末段字段名
     是否都能在响应可达 schema 中找到（防止引用了不存在的字段）。
  3) 枚举闭集一致性（CE-1~CE-3）：控制台**声称**的枚举值必须来自契约。
     - CE-1：console-views.md 表格行里列出的枚举值，必须是契约中同名属性
       的 enum 值（防止文档写出契约里根本不存在的枚举值，例如把契约的
       `pending` 写成 `queued`、把契约的 `acked` 写成 `acknowledged`）；
     - CE-2：控制台源码里的枚举联合类型必须与契约**逐字相等**；
     - CE-3：i18n 的枚举文案键必须覆盖契约枚举的**每一个**值。

用法：
    python docs/platform/_check_console_coverage.py
    python docs/platform/_check_console_coverage.py --verbose   # 打印缺失明细

退出码：0 = 通过；1 = 覆盖率不达标、存在悬空引用或枚举不一致；2 = 执行错误
"""

from __future__ import annotations

import io
import os
import re
import sys

try:
    import yaml
except ImportError:  # pragma: no cover
    sys.stderr.write("需要 pyyaml：pip install pyyaml\n")
    raise SystemExit(2)

HERE = os.path.dirname(os.path.abspath(__file__))
DOCS = os.path.dirname(HERE)
ROOT = os.path.dirname(DOCS)
OPENAPI = os.path.join(DOCS, "contracts", "openapi.yaml")
VIEWS = os.path.join(HERE, "console-views.md")

THRESHOLD = 0.95
METHODS = ("get", "post", "put", "patch", "delete", "head", "options")


def load_yaml(path):
    with io.open(path, encoding="utf-8") as fh:
        return yaml.safe_load(fh)


def schema_props(schemas, name, _seen=None):
    """展开一个 schema 的属性（含 allOf 展开）。"""
    _seen = _seen or set()
    if name in _seen:
        return {}
    _seen.add(name)
    sc = schemas.get(name)
    if not isinstance(sc, dict):
        return {}
    props = {}
    for a in sc.get("allOf") or []:
        if isinstance(a, dict):
            if "$ref" in a:
                props.update(schema_props(schemas, a["$ref"].split("/")[-1], _seen))
            props.update(a.get("properties") or {})
    props.update(sc.get("properties") or {})
    return props


def collect_response_roots(spec):
    """收集 responses 中可达的 schema 名。"""
    roots = set()

    def walk(node):
        if isinstance(node, dict):
            for key, value in node.items():
                if key == "$ref" and isinstance(value, str) and value.startswith("#/components/schemas/"):
                    roots.add(value.split("/")[-1])
                else:
                    walk(value)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    for path_item in (spec.get("paths") or {}).values():
        for method in METHODS:
            op = path_item.get(method)
            if isinstance(op, dict):
                walk(op.get("responses") or {})
    return roots


def collect_leaves(schemas, roots):
    """返回 (叶字段名集合, 容器名集合, 自由形状容器名集合, 明细)。"""
    leaves = set()
    containers = set()
    freeform = set()
    detail = []
    seen = set()

    def is_freeform_object(value):
        if not isinstance(value, dict):
            return False
        if value.get("type") == "object":
            return not value.get("properties")
        if value.get("type") == "array":
            items = value.get("items")
            return isinstance(items, dict) and items.get("type") == "object" and not items.get("properties")
        return False

    def visit_props(props, owner):
        """处理一组内联属性（可能嵌套内联对象）。"""
        for key, value in props.items():
            if not isinstance(value, dict):
                leaves.add(key)
                detail.append((owner, key))
                continue
            ref = value.get("$ref")
            if not ref and isinstance(value.get("items"), dict):
                ref = value["items"].get("$ref")
            if ref:
                containers.add(key)
                visit(ref.split("/")[-1])
                continue
            if is_freeform_object(value):
                containers.add(key)
                freeform.add(key)
                continue
            inner = value.get("properties")
            if inner:
                containers.add(key)
                visit_props(inner, owner)
                continue
            items = value.get("items")
            if isinstance(items, dict) and items.get("properties"):
                containers.add(key)
                visit_props(items["properties"], owner)
                continue
            if value.get("type") in ("array", "object"):
                containers.add(key)
                continue
            leaves.add(key)
            detail.append((owner, key))

    def visit(name):
        if name in seen:
            return
        seen.add(name)
        visit_props(schema_props(schemas, name), name)

    for r in sorted(roots):
        visit(r)
    return leaves, containers, freeform, detail


def schema_enum(schemas, schema_name, prop_name):
    """取某个 schema 某个属性的 enum 值列表（没有则返回空列表）。"""
    props = schema_props(schemas, schema_name)
    value = props.get(prop_name)
    if not isinstance(value, dict):
        return []
    enum = value.get("enum")
    if not isinstance(enum, list):
        return []
    return [str(v) for v in enum]


# 控制台源码里的枚举联合类型 → 契约 schema 的属性（必须**逐字相等**）。
CONSOLE_ENUM_TYPES = [
    {
        "id": "CE-2",
        "desc": "控制台 TaskStatus 联合类型 ≡ openapi Task.status.enum",
        "file": os.path.join("apps", "console", "src", "api", "tasks.ts"),
        "pattern": r"export\s+type\s+TaskStatus\s*=\s*([^;]+);",
        "schema": "Task",
        "property": "status",
    },
    {
        "id": "CE-2b",
        "desc": "控制台 OrchestrationStatus 闭集 ≡ openapi Orchestration.status.enum",
        "file": os.path.join("apps", "console", "src", "api", "orchestrations.ts"),
        "pattern": r"export\s+const\s+ORCHESTRATION_STATUSES\s*=\s*\[([^\]]+)\]",
        "schema": "Orchestration",
        "property": "status",
    },
    {
        "id": "CE-2c",
        "desc": "控制台 OrchestrationExecutionStatus 闭集 ≡ openapi OrchestrationExecution.status.enum",
        "file": os.path.join("apps", "console", "src", "api", "orchestrations.ts"),
        "pattern": (
            r"export\s+const\s+ORCHESTRATION_EXECUTION_STATUSES\s*=\s*\[([^\]]+)\]"
        ),
        "schema": "OrchestrationExecution",
        "property": "status",
    },
    {
        "id": "CE-2d",
        "desc": "控制台 NodeStateStatus 闭集 ≡ openapi OrchestrationExecution.node_states[].status.enum",
        "file": os.path.join("apps", "console", "src", "api", "orchestrations.ts"),
        "pattern": r"export\s+const\s+NODE_STATE_STATUSES\s*=\s*\[([^\]]+)\]",
        "schema": "OrchestrationExecution",
        "property": "node_states[].status",
    },
    {
        "id": "CE-2e",
        "desc": "控制台 ProjectStatus 闭集 ≡ openapi Project.status.enum",
        "file": os.path.join("apps", "console", "src", "api", "projects.ts"),
        "pattern": r"export\s+const\s+PROJECT_STATUSES\s*=\s*\[([^\]]+)\]",
        "schema": "Project",
        "property": "status",
    },
    {
        "id": "CE-2f",
        "desc": "控制台 MemberRole 闭集 ≡ openapi Member.role.enum",
        "file": os.path.join("apps", "console", "src", "api", "members.ts"),
        "pattern": r"export\s+const\s+MEMBER_ROLES\s*=\s*\[([^\]]+)\]",
        "schema": "Member",
        "property": "role",
    },
    {
        "id": "CE-2g",
        "desc": "控制台 BootstrapCredentialStatus 闭集 ≡ openapi BootstrapCredential.status.enum",
        "file": os.path.join("apps", "console", "src", "api", "bootstrap-credentials.ts"),
        "pattern": r"export\s+const\s+BOOTSTRAP_CREDENTIAL_STATUSES\s*=\s*\[([^\]]+)\]",
        "schema": "BootstrapCredential",
        "property": "status",
    },
    # ---- V-10 注册向导（§12）----
    {
        "id": "CE-2h",
        "desc": "控制台 ManifestSchemaVersion 闭集 ≡ openapi AgentManifest.schema_version.enum",
        "file": os.path.join("apps", "console", "src", "api", "registration.ts"),
        "pattern": r"export\s+const\s+MANIFEST_SCHEMA_VERSIONS\s*=\s*\[([^\]]+)\]",
        "schema": "AgentManifest",
        "property": "schema_version",
    },
    {
        "id": "CE-2i",
        "desc": "控制台 ManifestAgentType 闭集 ≡ openapi AgentManifest.agent.type.enum",
        "file": os.path.join("apps", "console", "src", "api", "registration.ts"),
        "pattern": r"export\s+const\s+MANIFEST_AGENT_TYPES\s*=\s*\[([^\]]+)\]",
        "schema": "AgentManifest",
        "property": "agent.type",
    },
    {
        "id": "CE-2j",
        "desc": "控制台 ManifestRuntimeProtocol 闭集 ≡ openapi AgentManifest.runtime.protocol.enum",
        "file": os.path.join("apps", "console", "src", "api", "registration.ts"),
        "pattern": r"export\s+const\s+MANIFEST_RUNTIME_PROTOCOLS\s*=\s*\[([^\]]+)\]",
        "schema": "AgentManifest",
        "property": "runtime.protocol",
    },
    {
        "id": "CE-2k",
        "desc": "控制台 ManifestContractMode 闭集 ≡ openapi AgentManifest.runtime.contract_mode.enum",
        "file": os.path.join("apps", "console", "src", "api", "registration.ts"),
        "pattern": r"export\s+const\s+MANIFEST_CONTRACT_MODES\s*=\s*\[([^\]]+)\]",
        "schema": "AgentManifest",
        "property": "runtime.contract_mode",
    },
    {
        "id": "CE-2l",
        "desc": "控制台 ManifestAuthType 闭集 ≡ openapi AgentManifest.auth.type.enum",
        "file": os.path.join("apps", "console", "src", "api", "registration.ts"),
        "pattern": r"export\s+const\s+MANIFEST_AUTH_TYPES\s*=\s*\[([^\]]+)\]",
        "schema": "AgentManifest",
        "property": "auth.type",
    },
    {
        "id": "CE-2m",
        "desc": "控制台 RegisterStatus 闭集 ≡ openapi RegisterResponse.status.enum",
        "file": os.path.join("apps", "console", "src", "api", "registration.ts"),
        "pattern": r"export\s+const\s+REGISTER_STATUSES\s*=\s*\[([^\]]+)\]",
        "schema": "RegisterResponse",
        "property": "status",
    },
    {
        "id": "CE-2n",
        "desc": "控制台 RegisterCredentialType 闭集 ≡ openapi RegisterResponse.credential.type.enum",
        "file": os.path.join("apps", "console", "src", "api", "registration.ts"),
        "pattern": r"export\s+const\s+REGISTER_CREDENTIAL_TYPES\s*=\s*\[([^\]]+)\]",
        "schema": "RegisterResponse",
        "property": "credential.type",
    },
]

# i18n 枚举文案键前缀 → 契约 schema 的属性（必须**覆盖每一个**枚举值）。
CONSOLE_I18N_ENUMS = [
    {
        "id": "CE-3",
        "desc": "i18n 枚举文案键覆盖 openapi Task.status.enum 的每个值",
        "prefix": "enum.task.status.",
        "schema": "Task",
        "property": "status",
        "files": [
            os.path.join("apps", "console", "src", "i18n", "locales", "zh-CN.ts"),
            os.path.join("apps", "console", "src", "i18n", "locales", "en-US.ts"),
        ],
    },
    {
        "id": "CE-3b",
        "desc": "i18n 枚举文案键覆盖 openapi Orchestration.status.enum 的每个值",
        "prefix": "enum.orchestration.status.",
        "schema": "Orchestration",
        "property": "status",
        "files": [
            os.path.join("apps", "console", "src", "i18n", "locales", "zh-CN.ts"),
            os.path.join("apps", "console", "src", "i18n", "locales", "en-US.ts"),
        ],
    },
    {
        "id": "CE-3c",
        "desc": "i18n 枚举文案键覆盖 openapi OrchestrationExecution.status.enum 的每个值",
        "prefix": "enum.orchestration.execution.status.",
        "schema": "OrchestrationExecution",
        "property": "status",
        "files": [
            os.path.join("apps", "console", "src", "i18n", "locales", "zh-CN.ts"),
            os.path.join("apps", "console", "src", "i18n", "locales", "en-US.ts"),
        ],
    },
    {
        "id": "CE-3d",
        "desc": "i18n 枚举文案键覆盖 openapi OrchestrationExecution.node_states[].status.enum 的每个值",
        "prefix": "enum.orchestration.node.status.",
        "schema": "OrchestrationExecution",
        "property": "node_states[].status",
        "files": [
            os.path.join("apps", "console", "src", "i18n", "locales", "zh-CN.ts"),
            os.path.join("apps", "console", "src", "i18n", "locales", "en-US.ts"),
        ],
    },
    {
        "id": "CE-3e",
        "desc": "i18n 枚举文案键覆盖 openapi Project.status.enum 的每个值",
        "prefix": "enum.project.status.",
        "schema": "Project",
        "property": "status",
        "files": [
            os.path.join("apps", "console", "src", "i18n", "locales", "zh-CN.ts"),
            os.path.join("apps", "console", "src", "i18n", "locales", "en-US.ts"),
        ],
    },
    {
        "id": "CE-3f",
        "desc": "i18n 枚举文案键覆盖 openapi Member.role.enum 的每个值",
        "prefix": "enum.member.role.",
        "schema": "Member",
        "property": "role",
        "files": [
            os.path.join("apps", "console", "src", "i18n", "locales", "zh-CN.ts"),
            os.path.join("apps", "console", "src", "i18n", "locales", "en-US.ts"),
        ],
    },
    {
        "id": "CE-3g",
        "desc": "i18n 枚举文案键覆盖 openapi BootstrapCredential.status.enum 的每个值",
        "prefix": "enum.bootstrap.status.",
        "schema": "BootstrapCredential",
        "property": "status",
        "files": [
            os.path.join("apps", "console", "src", "i18n", "locales", "zh-CN.ts"),
            os.path.join("apps", "console", "src", "i18n", "locales", "en-US.ts"),
        ],
    },
    # ---- V-10 注册向导（§12）----
    {
        "id": "CE-3h",
        "desc": "i18n 枚举文案键覆盖 openapi AgentManifest.schema_version.enum 的每个值",
        "prefix": "enum.manifest.schema.version.",
        "schema": "AgentManifest",
        "property": "schema_version",
        "files": [
            os.path.join("apps", "console", "src", "i18n", "locales", "zh-CN.ts"),
            os.path.join("apps", "console", "src", "i18n", "locales", "en-US.ts"),
        ],
    },
    {
        "id": "CE-3i",
        "desc": "i18n 枚举文案键覆盖 openapi AgentManifest.agent.type.enum 的每个值",
        "prefix": "enum.type.",
        "schema": "AgentManifest",
        "property": "agent.type",
        "files": [
            os.path.join("apps", "console", "src", "i18n", "locales", "zh-CN.ts"),
            os.path.join("apps", "console", "src", "i18n", "locales", "en-US.ts"),
        ],
    },
    {
        "id": "CE-3j",
        "desc": "i18n 枚举文案键覆盖 openapi AgentManifest.runtime.protocol.enum 的每个值",
        "prefix": "enum.runtime.protocol.",
        "schema": "AgentManifest",
        "property": "runtime.protocol",
        "files": [
            os.path.join("apps", "console", "src", "i18n", "locales", "zh-CN.ts"),
            os.path.join("apps", "console", "src", "i18n", "locales", "en-US.ts"),
        ],
    },
    {
        "id": "CE-3k",
        "desc": "i18n 枚举文案键覆盖 openapi AgentManifest.runtime.contract_mode.enum 的每个值",
        "prefix": "enum.contract.mode.",
        "schema": "AgentManifest",
        "property": "runtime.contract_mode",
        "files": [
            os.path.join("apps", "console", "src", "i18n", "locales", "zh-CN.ts"),
            os.path.join("apps", "console", "src", "i18n", "locales", "en-US.ts"),
        ],
    },
    {
        "id": "CE-3l",
        "desc": "i18n 枚举文案键覆盖 openapi AgentManifest.auth.type.enum 的每个值",
        "prefix": "enum.auth.type.",
        "schema": "AgentManifest",
        "property": "auth.type",
        "files": [
            os.path.join("apps", "console", "src", "i18n", "locales", "zh-CN.ts"),
            os.path.join("apps", "console", "src", "i18n", "locales", "en-US.ts"),
        ],
    },
    {
        "id": "CE-3m",
        "desc": "i18n 枚举文案键覆盖 openapi RegisterResponse.status.enum 的每个值",
        "prefix": "enum.register.status.",
        "schema": "RegisterResponse",
        "property": "status",
        "files": [
            os.path.join("apps", "console", "src", "i18n", "locales", "zh-CN.ts"),
            os.path.join("apps", "console", "src", "i18n", "locales", "en-US.ts"),
        ],
    },
    {
        "id": "CE-3n",
        "desc": "i18n 枚举文案键覆盖 openapi RegisterResponse.credential.type.enum 的每个值",
        "prefix": "enum.register.credential.type.",
        "schema": "RegisterResponse",
        "property": "credential.type",
        "files": [
            os.path.join("apps", "console", "src", "i18n", "locales", "zh-CN.ts"),
            os.path.join("apps", "console", "src", "i18n", "locales", "en-US.ts"),
        ],
    },
]

PATH_CELL_RE = re.compile(r"`(data\.[A-Za-z0-9_.\[\]{}]+)`")
TOKEN_RE = re.compile(r"`([A-Za-z0-9_.\-]+)`")

# 文档里"声称了枚举值"的表格行 → 契约 schema 的属性。
#
# 为什么用**显式声明**而不是"扫全文找同名字段"：`status` / `type` / `role`
# 这类属性名在契约里对应**多个** schema（任务状态、智能体期望态、部署状态、
# 告警状态、编排状态……），光看属性名无法判定文档说的是哪一个。
# 因此这里逐条写明"哪一节、哪一行、对应契约的哪个属性"，断言**集合相等**。
#
# 新增视图时，若新表行列出了枚举值，就在这里补一条断言——
# 这正是把"文档写错枚举值"变成**机器拦得住**的地方。
ENUM_CLAIMS = [
    {
        "id": "CE-1.1",
        "desc": "V-06 任务状态徽章",
        "heading": "## 8. V-06 异步任务",
        "row": r"\|\s*状态\s*\|\s*`data\.status`",
        "schema": "Task",
        "property": "status",
    },
    {
        "id": "CE-1.2",
        "desc": "V-05 调用类型",
        "heading": "### 7.1 列表",
        "row": r"`data\.items\[\]\.call_kind`",
        "schema": "CallRecord",
        "property": "call_kind",
    },
    {
        "id": "CE-1.3",
        "desc": "V-05 调用结果",
        "heading": "### 7.1 列表",
        "row": r"`data\.items\[\]\.result`",
        "schema": "CallRecord",
        "property": "result",
    },
    {
        "id": "CE-1.4",
        "desc": "V-07 告警严重级别",
        "heading": "### 9.1 告警列表",
        "row": r"`data\.items\[\]\.severity`",
        "schema": "Alert",
        "property": "severity",
    },
    {
        "id": "CE-1.5",
        "desc": "V-07 告警状态",
        "heading": "### 9.1 告警列表",
        "row": r"`data\.items\[\]\.status`",
        "schema": "Alert",
        "property": "status",
    },
    {
        "id": "CE-1.6",
        "desc": "V-03 版本状态",
        "heading": "### 5.3 Tab-3 版本与部署",
        "row": r"`data\.versions\[\]\.status`",
        "schema": "AgentVersion",
        "property": "status",
    },
    {
        "id": "CE-1.7",
        "desc": "V-03 凭证方向",
        "heading": "### 5.5 Tab-5 凭证",
        "row": r"`data\.items\[\]\.direction`",
        "schema": "Credential",
        "property": "direction",
    },
    {
        "id": "CE-1.8",
        "desc": "V-03 凭证状态",
        "heading": "### 5.5 Tab-5 凭证",
        "row": r"`data\.items\[\]\.status`",
        "schema": "Credential",
        "property": "status",
    },
    {
        "id": "CE-1.9",
        "desc": "V-03 依赖类型",
        "heading": "### 5.6 Tab-6 依赖",
        "row": r"`data\.dependencies\[\]\.kind`",
        "schema": "AgentDependency",
        "property": "kind",
    },
    {
        "id": "CE-1.10",
        "desc": "V-03 契约模式",
        "heading": "### 5.1.1 Tab-1 内的两个扩展区块",
        "row": r"`data\.endpoints\.contract_mode`",
        "schema": "AgentDetail",
        "property": "endpoints.contract_mode",
    },
    {
        "id": "CE-1.11",
        "desc": "V-01 配置作用域",
        "heading": "### 5.4 Tab-4 配置（Config）",
        "row": r"`data\.scope`",
        "schema": "AgentConfig",
        "property": "scope",
    },
    {
        "id": "CE-1.12",
        "desc": "V-09 编排状态（列表）",
        "heading": "### 11.1 定义列表",
        "row": r"\|\s*状态\s*\|\s*`data\.items\[\]\.status`",
        "schema": "Orchestration",
        "property": "status",
    },
    {
        "id": "CE-1.13",
        "desc": "V-09 编排状态（详情）",
        "heading": "### 11.2 详情与执行",
        "row": r"\|\s*状态\s*\|\s*`data\.status`",
        "schema": "Orchestration",
        "property": "status",
    },
    {
        "id": "CE-1.14",
        "desc": "V-09b 编排执行状态",
        "heading": "### 11.2 详情与执行",
        "row": r"\|\s*状态\s*\|\s*`data\.items\[\]\.status`",
        "schema": "OrchestrationExecution",
        "property": "status",
    },
    {
        "id": "CE-1.15",
        "desc": "V-09b 节点状态",
        "heading": "### 11.2 详情与执行",
        "row": r"`data\.items\[\]\.node_states\[\]\.status`",
        "schema": "OrchestrationExecution",
        "property": "node_states[].status",
    },
    {
        "id": "CE-1.16",
        "desc": "V-11 项目状态徽章",
        "heading": "#### V-11 项目设置",
        "row": r"\|\s*项目状态\s*\|\s*`data\.status`",
        "schema": "Project",
        "property": "status",
    },
    {
        "id": "CE-1.17",
        "desc": "V-11c 成员角色徽章",
        "heading": "#### V-11c 成员管理",
        "row": r"\|\s*角色\s*\|\s*`data\.items\[\]\.role`",
        "schema": "Member",
        "property": "role",
    },
    {
        "id": "CE-1.18",
        "desc": "V-13 自举凭证状态徽章",
        "heading": "### 12.6 V-13 自举凭证（Bootstrap Credentials）",
        "row": r"\|\s*状态\s*\|\s*`data\.items\[\]\.status`",
        "schema": "BootstrapCredential",
        "property": "status",
    },
    {
        "id": "CE-1.19",
        "desc": "V-10 注册状态徽章",
        "heading": "### 12.2 注册响应",
        "row": r"\|\s*注册状态\s*\|\s*`data\.status`",
        "schema": "RegisterResponse",
        "property": "status",
    },
    {
        "id": "CE-1.20",
        "desc": "V-10 入向凭证类型徽章",
        "heading": "### 12.2 注册响应",
        "row": r"\|\s*`data\.credential\.type`",
        "schema": "RegisterResponse",
        "property": "credential.type",
    },
]


def schema_enum_path(schemas, schema_name, prop_path):
    """
    按点号路径取属性的 enum 值。

    支持三种写法：

    - `status` —— 直接属性；
    - `endpoints.contract_mode` —— 内联嵌套对象；
    - `node_states[].status` —— **数组元素**上的具名属性。

    数组下钻是必需的：`node_states[]` 的元素在契约里是**内联**对象，
    不是具名 schema，只有沿着 `items` 往下走才拿得到它的 `enum`。
    """
    node = {"properties": schema_props(schemas, schema_name)}
    for seg in prop_path.split("."):
        props = node.get("properties") or {}
        is_array = seg.endswith("[]")
        key = seg[:-2] if is_array else seg
        value = props.get(key)
        if not isinstance(value, dict):
            return []
        if is_array:
            items = value.get("items")
            if not isinstance(items, dict):
                return []
            node = items
        else:
            node = value
    enum = node.get("enum")
    if not isinstance(enum, list):
        return []
    return [str(v) for v in enum]


def section_lines(doc, heading):
    """取某个二级/三级标题下的行（到下一个同级或更高级标题为止）。"""
    lines = doc.splitlines()
    start = None
    level = len(heading.split(" ")[0])
    for idx, line in enumerate(lines):
        if line.startswith(heading):
            start = idx
            break
    if start is None:
        return []
    end = len(lines)
    for idx in range(start + 1, len(lines)):
        stripped = lines[idx].strip()
        if stripped.startswith("#"):
            cur_level = len(stripped.split(" ")[0])
            if cur_level <= level:
                end = idx
                break
    return [(n + 1, lines[n]) for n in range(start, end)]


def claimed_tokens(row_text):
    """取表格行里"声称的枚举值"：路径单元格之后、第一个含 ≥2 个反引号词的单元格。"""
    cells = [c.strip() for c in row_text.strip().strip("|").split("|")]
    path_idx = None
    for idx, cell in enumerate(cells):
        if PATH_CELL_RE.fullmatch(cell):
            path_idx = idx
            break
    if path_idx is None:
        return []
    for cell in cells[path_idx + 1 :]:
        tokens = sorted(set(TOKEN_RE.findall(cell)))
        if len(tokens) >= 2:
            return tokens
    return []


def scan_doc_enum_claims(doc, schemas):
    """按 ENUM_CLAIMS 逐条核对文档里的枚举声称，返回违约明细。"""
    violations = []
    for claim in ENUM_CLAIMS:
        rows = section_lines(doc, claim["heading"])
        matched = [(no, text) for no, text in rows if re.search(claim["row"], text)]
        if not matched:
            violations.append((claim["id"], claim["desc"], "文档里找不到对应行", []))
            continue
        expected = sorted(set(schema_enum_path(schemas, claim["schema"], claim["property"])))
        if not expected:
            violations.append(
                (claim["id"], claim["desc"], "契约里 %s.%s 没有 enum" % (claim["schema"], claim["property"]), [])
            )
            continue
        for no, text in matched:
            tokens = claimed_tokens(text)
            if not tokens:
                continue
            if tokens != expected:
                violations.append(
                    (
                        claim["id"],
                        claim["desc"],
                        "第 %d 行声称 %s，契约为 %s" % (no, tokens, expected),
                        [t for t in tokens if t not in expected],
                    )
                )
    return violations


def check_console_enum_types(schemas):
    problems = []
    for claim in CONSOLE_ENUM_TYPES:
        path = os.path.join(ROOT, claim["file"])
        try:
            with io.open(path, encoding="utf-8") as fh:
                src = fh.read()
        except OSError as exc:
            problems.append((claim["id"], "读不到 %s：%s" % (claim["file"], exc)))
            continue
        m = re.search(claim["pattern"], src)
        if not m:
            problems.append((claim["id"], "源码里找不到 %s" % claim["pattern"]))
            continue
        values = set(re.findall(r'"([^"]+)"', m.group(1)))
        expected = set(schema_enum_path(schemas, claim["schema"], claim["property"]))
        if values != expected:
            problems.append(
                (
                    claim["id"],
                    "%s：源码=%s，契约=%s"
                    % (claim["desc"], sorted(values), sorted(expected)),
                )
            )
    return problems


def enum_i18n_segment(value):
    """
    枚举值 → i18n 键的一段。

    控制台的 `t.enum(namespace, value)` 把**命名空间**与**取值**里的下划线
    都折成点（见 `apps/console/src/i18n/index.ts` 的 `normalizeEnumSegment`），
    所以 `project_owner` 对应的键尾段是 `project.owner`，**不是** `project_owner`。

    这里必须复刻同一套折叠规则，否则契约里带下划线的枚举值（成员角色
    `project_owner` / `project_admin`）会被判成"缺文案键"——那是**误报**，
    而误报会让门禁失去意义。
    """
    return str(value).replace("_", ".")


def check_i18n_enum_keys(schemas):
    problems = []
    for claim in CONSOLE_I18N_ENUMS:
        expected = schema_enum_path(schemas, claim["schema"], claim["property"])
        for rel in claim["files"]:
            path = os.path.join(ROOT, rel)
            try:
                with io.open(path, encoding="utf-8") as fh:
                    src = fh.read()
            except OSError as exc:
                problems.append((claim["id"], "读不到 %s：%s" % (rel, exc)))
                continue
            missing = [
                v
                for v in expected
                if ('"%s%s"' % (claim["prefix"], enum_i18n_segment(v))) not in src
            ]
            if missing:
                problems.append((claim["id"], "%s 缺枚举文案键：%s" % (rel, missing)))
    return problems


def main():
    spec = load_yaml(OPENAPI)
    schemas = spec.get("components", {}).get("schemas", {}) or {}
    roots = collect_response_roots(spec)
    leaves, containers, freeform, detail = collect_leaves(schemas, roots)

    with io.open(VIEWS, encoding="utf-8") as fh:
        doc = fh.read()

    # 后端字段名在文档中以反引号包裹出现；用词边界判断，避免 "id" 命中 "agent_id"
    covered = set()
    for leaf in leaves:
        if re.search(r"(?<![\w])%s(?![\w])" % re.escape(leaf), doc):
            covered.add(leaf)
    missing = sorted(leaves - covered)

    total = len(leaves)
    hit = len(covered)
    ratio = (hit / total) if total else 1.0

    # ---- 正向：文档里 `data.xxx` 引用的末段字段名 ----
    dangling = set()
    for m in re.finditer(r"`data\.([A-Za-z0-9_.\[\]{}]+)`", doc):
        raw = m.group(1)
        if raw.endswith("{}"):
            # 自由形状对象，其内部键不受 schema 约束
            continue
        segs = [s for s in raw.split(".") if s]
        if not segs:
            continue
        last = segs[-1].replace("[]", "")
        if not last:
            continue
        # 父级是自由形状容器时，内部键由数据决定，不做校验
        if len(segs) >= 2:
            parent = segs[-2].replace("[]", "")
            if parent in freeform:
                continue
        if last in leaves or last in containers:
            continue
        dangling.add(last)

    print("=" * 72)
    print("控制台视图字段覆盖率校验")
    print("=" * 72)
    print("响应可达 schema 数：%d" % len(roots))
    print("响应可达叶字段数：%d" % total)
    print("已在 console-views.md 中出现：%d" % hit)
    print("反向覆盖率：%.2f%%（阈值 %.0f%%）" % (ratio * 100, THRESHOLD * 100))
    if missing:
        print("未覆盖字段（%d）：%s" % (len(missing), ", ".join(missing)))
    print("-" * 72)
    print("文档引用但后端不存在的字段（%d）：%s" % (len(dangling), ", ".join(dangling) if dangling else "无"))
    print("-" * 72)

    # ---- 枚举闭集一致性（CE-1~CE-3）----
    doc_violations = scan_doc_enum_claims(doc, schemas)
    type_problems = check_console_enum_types(schemas)
    i18n_problems = check_i18n_enum_keys(schemas)

    print("CE-1 文档枚举值 ≡ 契约枚举（%d 处违约）：" % len(doc_violations))
    for cid, desc, detail_text, bad in doc_violations:
        print("  %s %s：%s%s" % (cid, desc, detail_text, ("　越界值：%s" % bad) if bad else ""))
    print("CE-2 控制台枚举联合类型 ≡ 契约（%d 处违约）：" % len(type_problems))
    for cid, detail_text in type_problems:
        print("  %s %s" % (cid, detail_text))
    print("CE-3 i18n 枚举文案键覆盖（%d 处违约）：" % len(i18n_problems))
    for cid, detail_text in i18n_problems:
        print("  %s %s" % (cid, detail_text))
    print("-" * 72)

    ok = (
        ratio >= THRESHOLD
        and not dangling
        and not doc_violations
        and not type_problems
        and not i18n_problems
    )
    print("结论：%s" % ("PASS" if ok else "FAIL"))
    if "--verbose" in sys.argv[1:] and missing:
        print("\n缺失明细：")
        for schema, field in detail:
            if field in missing:
                print("  %-26s %s" % (schema, field))
    return 0 if ok else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception as exc:  # pragma: no cover
        sys.stderr.write("执行错误：%s\n" % exc)
        raise SystemExit(2)
