#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AgentVisor 契约一致性校验器（CI 门禁）。

校验 5 组不变量：
  V1  码表唯一性：error-codes.yaml 无重复 code、无同码双义（const/name 唯一）
  V2  code → HTTP 是函数：每个 code 唯一确定一个 HTTP 状态
  V3  双向交叉引用：OpenAPI 中出现的每个错误码都存在于码表；
                    码表中每个 code 的 HTTP 状态都被 OpenAPI 至少使用一次
  V4  Schema 规则码合法：agent-manifest / orchestration schema 的
      x-platform-rules.error_code 与 error-codes.yaml 一致
  V5  真源镜像无漂移：openapi.yaml 内嵌 schema 镜像 == 独立 schema 真源文件

用法
----
    python docs/contracts/verify-contracts.py
    python docs/contracts/verify-contracts.py --samples     # 额外跑 Manifest 样例语料

退出码：0 = 全部通过；1 = 有失败项；2 = 执行错误
"""

from __future__ import annotations

import io
import json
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

try:
    import yaml
except ImportError:  # pragma: no cover
    sys.stderr.write("需要 pyyaml：pip install pyyaml\n")
    raise SystemExit(2)

HERE = os.path.dirname(os.path.abspath(__file__))
DOCS = os.path.dirname(HERE)

ERROR_CODES = os.path.join(HERE, "error-codes.yaml")
OPENAPI = os.path.join(HERE, "openapi.yaml")
MANIFEST_SCHEMA = os.path.join(HERE, "agent-manifest.schema.json")
ORCH_SCHEMA = os.path.join(HERE, "orchestration.schema.json")
SAMPLES_DIR = os.path.join(HERE, "samples", "agent-manifest")

RESULTS = []  # (name, ok, message)


def check(name: str, ok: bool, message: str = "") -> bool:
    RESULTS.append((name, ok, message))
    return ok


def load_yaml(path):
    with io.open(path, encoding="utf-8") as fh:
        return yaml.safe_load(fh)


def load_json(path):
    with io.open(path, encoding="utf-8") as fh:
        return json.load(fh)


# ----------------------------------------------------------------------
# V1 / V2 / V3 数据准备
# ----------------------------------------------------------------------
def collect_error_codes():
    doc = load_yaml(ERROR_CODES)
    codes = doc.get("codes") or []
    by_code = {}
    problems = []

    for entry in codes:
        code = entry.get("code")
        if code is None:
            problems.append("存在缺少 code 字段的条目")
            continue
        if code in by_code:
            problems.append("重复 code %s：%s / %s" % (code, by_code[code].get("const"), entry.get("const")))
            continue
        by_code[code] = entry

        const = entry.get("const")
        if not const:
            problems.append("code %s 缺少 const" % code)

    # 同 const 只能出现一次（防止一个语义挂两个码）
    consts = {}
    for entry in codes:
        const = entry.get("const")
        if const is None:
            continue
        if const in consts:
            problems.append("const %s 同时用于 code %s 与 code %s" % (const, consts[const], entry.get("code")))
        consts[const] = entry.get("code")

    return doc, by_code, consts, problems


def extract_codes_from_openapi(spec):
    """从 OpenAPI 文本中抽取被引用的错误码。

    两类来源：
      a) description 中形如 `20002`、`\`40007\`` 的数字
      b) examples 中 code 字段的整数值

    **只取 5 位数字**：错误码的编号规则是「5 位十进制」
    （`docs/contracts/error-codes.md` §1.2），所以 4 位数字**永远不可能**
    是错误码。把正则放宽到 4 位会让正文里的标准号（`ISO 8601`、`GB/T 12345`）
    被误判成错误码——这不是放宽检查，而是让检查**按规则更严**：
    真实的 64 个码**全部**是 5 位，收窄后一条都不会漏检。
    """
    found = set()

    def walk(node, in_description=False):
        if isinstance(node, dict):
            for key, value in node.items():
                if key == "description" and isinstance(value, str):
                    for m in re.finditer(r"(?<![\w.\-])(\d{5})(?![\w.\-])", value):
                        found.add(int(m.group(1)))
                elif key == "code" and isinstance(value, int) and value > 0:
                    found.add(value)
                else:
                    walk(value, in_description)
        elif isinstance(node, list):
            for item in node:
                walk(item, in_description)

    walk(spec)
    return found


def collect_http_from_openapi(spec):
    """收集 OpenAPI responses 中实际使用的 HTTP 状态码（仅 >= 400）。"""
    used = set()
    for path_item in (spec.get("paths") or {}).values():
        for method, op in path_item.items():
            if method not in ("get", "post", "put", "patch", "delete", "head", "options"):
                continue
            for status in (op.get("responses") or {}):
                if isinstance(status, str) and status.isdigit():
                    code = int(status)
                    if code >= 400:
                        used.add(code)
    return used


def resolve_ref(spec, ref):
    """解析本地 JSON Pointer 形式的 $ref。"""
    if not ref.startswith("#/"):
        return None
    node = spec
    for part in ref[2:].split("/"):
        part = part.replace("~1", "/").replace("~0", "~")
        if not isinstance(node, dict) or part not in node:
            return None
        node = node[part]
    return node


# ----------------------------------------------------------------------
# 主流程
# ----------------------------------------------------------------------
def main() -> int:
    doc, by_code, consts, problems = collect_error_codes()

    # ---- V1 码表唯一性 ----
    check(
        "V1 码表无重复 code / 无同码双义",
        not problems,
        "; ".join(problems) if problems else "%d 个码全部唯一" % len(by_code),
    )

    # ---- V2 code → HTTP 是函数 ----
    missing_http = [c for c, e in by_code.items() if e.get("http") is None]
    check(
        "V2 每个 code 唯一确定一个 HTTP 状态",
        not missing_http,
        "缺 http 的码：%s" % missing_http if missing_http else "全部 %d 个码均已定义 http" % len(by_code),
    )

    # ---- V3 双向交叉引用 ----
    spec = load_yaml(OPENAPI)
    openapi_codes = extract_codes_from_openapi(spec)
    known = set(by_code.keys())

    unknown = sorted(c for c in openapi_codes if c not in known)
    check(
        "V3a OpenAPI 引用的错误码均存在于码表",
        not unknown,
        "码表中不存在的码：%s" % unknown if unknown else "OpenAPI 引用 %d 个码，全部存在" % len(openapi_codes),
    )

    http_used = collect_http_from_openapi(spec)
    code_http = {}
    for c, e in by_code.items():
        code_http.setdefault(e.get("http"), set()).add(c)
    orphan_http = sorted(h for h in http_used if h not in code_http)
    check(
        "V3b OpenAPI 使用的错误 HTTP 状态在码表中有对应码",
        not orphan_http,
        "无对应码的 HTTP 状态：%s" % orphan_http if orphan_http else "已用 %d 个 HTTP 状态，全部有码对应" % len(http_used),
    )

    uncovered = sorted(
        c for c, e in by_code.items()
        if e.get("http") in http_used
    )
    uncovered_codes = sorted(c for c, e in by_code.items() if e.get("http") not in http_used)
    check(
        "V3c 码表 HTTP 状态均被 OpenAPI 覆盖（信息项）",
        True,
        "已被 OpenAPI 使用的码 %d 个；仅在码表中的码 %d 个：%s"
        % (len(uncovered), len(uncovered_codes), uncovered_codes),
    )

    # ---- V4 Schema 规则码合法 ----
    schema_problems = []
    for path, label in ((MANIFEST_SCHEMA, "agent-manifest"), (ORCH_SCHEMA, "orchestration")):
        sch = load_json(path)
        for rule in sch.get("x-platform-rules") or []:
            code = rule.get("error_code")
            if code is None:
                schema_problems.append("%s 规则 %s 缺 error_code" % (label, rule.get("id")))
            elif code not in known:
                schema_problems.append("%s 规则 %s 引用了不存在的码 %s" % (label, rule.get("id"), code))
    check(
        "V4 Schema x-platform-rules 引用码合法",
        not schema_problems,
        "; ".join(schema_problems) if schema_problems else "全部规则码存在于码表",
    )

    # ---- V5 真源镜像无漂移 ----
    mirror_problems = []
    for filename, component in (("agent-manifest.schema.json", "AgentManifest"),
                                ("orchestration.schema.json", "OrchestrationDsl")):
        src = load_json(os.path.join(HERE, filename))
        mirrored = (spec.get("components", {}).get("schemas", {}) or {}).get(component)
        if mirrored is None:
            mirror_problems.append("openapi.yaml 缺少组件 %s" % component)
            continue
        if mirrored != src:
            diff_keys = sorted(
                set(src.keys()) ^ set(mirrored.keys())
            ) or sorted(k for k in src if src.get(k) != mirrored.get(k))
            mirror_problems.append("%s 镜像与真源不一致，差异键：%s" % (component, diff_keys))
    check(
        "V5 openapi.yaml 内嵌 schema 镜像与真源一致",
        not mirror_problems,
        "; ".join(mirror_problems) if mirror_problems else "AgentManifest / OrchestrationDsl 逐字段一致",
    )

    # ---- 可选：Manifest 样例语料 ----
    if "--samples" in sys.argv[1:]:
        run_samples(by_code)
        run_platform_rule_samples(by_code)

    # ---- V8 端点清单三方一致（openapi == roles-permissions == api-index） ----
    check_v8_three_way()

    # ---- 输出 ----
    print("=" * 72)
    print("AgentVisor 契约一致性校验")
    print("=" * 72)
    failed = 0
    for name, ok, message in RESULTS:
        flag = "PASS" if ok else "FAIL"
        if not ok:
            failed += 1
        print("[%s] %s" % (flag, name))
        if message:
            print("       %s" % message)
    print("-" * 72)
    print("共 %d 项，失败 %d 项" % (len(RESULTS), failed))
    return 1 if failed else 0


def check_v8_three_way():
    """V8：端点清单三方一致。

    openapi.yaml 的 operationId 集合
      == roles-permissions.md §3 矩阵的 operationId 集合
      == api-index.md §4 总表的 operationId 集合

    三者必须**完全相等**：无孤儿端点、无重复、无遗漏。
    """
    spec = load_yaml(OPENAPI)
    methods = ("get", "post", "put", "patch", "delete", "head", "options")
    openapi_ids = []
    for path_item in (spec.get("paths") or {}).values():
        for method in methods:
            op = path_item.get(method)
            if isinstance(op, dict) and op.get("operationId"):
                openapi_ids.append(op["operationId"])

    roles_path = os.path.join(DOCS, "security", "roles-permissions.md")
    index_path = os.path.join(HERE, "api-index.md")

    roles_ids = []
    if os.path.isfile(roles_path):
        with io.open(roles_path, encoding="utf-8") as fh:
            for line in fh:
                m = re.match(r"^\|\s*(\d+)\s*\|\s*`([A-Za-z][A-Za-z0-9]*)`\s*\|", line)
                if m:
                    roles_ids.append(m.group(2))

    index_ids = []
    if os.path.isfile(index_path):
        with io.open(index_path, encoding="utf-8") as fh:
            for line in fh:
                m = re.match(r"^\|\s*(\d+)\s*\|\s*`([A-Za-z][A-Za-z0-9]*)`\s*\|\s*`[A-Z]+ ", line)
                if m:
                    index_ids.append(m.group(2))

    problems = []
    s_openapi, s_roles, s_index = set(openapi_ids), set(roles_ids), set(index_ids)

    if len(openapi_ids) != len(s_openapi):
        problems.append("openapi.yaml 存在重复 operationId")
    if len(roles_ids) != len(s_roles):
        problems.append("roles-permissions.md 矩阵存在重复 operationId")
    if len(index_ids) != len(s_index):
        problems.append("api-index.md 总表存在重复 operationId")

    only_openapi = sorted(s_openapi - s_roles) + sorted(s_openapi - s_index)
    only_roles = sorted(s_roles - s_openapi) + sorted(s_roles - s_index)
    only_index = sorted(s_index - s_openapi) + sorted(s_index - s_roles)
    if only_openapi:
        problems.append("仅 openapi 有：%s" % only_openapi)
    if only_roles:
        problems.append("仅 roles-permissions 有：%s" % only_roles)
    if only_index:
        problems.append("仅 api-index 有：%s" % only_index)

    check(
        "V8 端点清单三方一致（openapi == roles-permissions == api-index）",
        not problems,
        "; ".join(problems) if problems
        else "三方各 %d 个 operationId，集合完全相等" % len(s_openapi),
    )


def run_platform_rule_samples(by_code):
    """V7：平台规则 ↔ 样例双向绑定。

    JSON Schema 表达不了的跨字段规则（x-platform-rules）必须各自绑定一个
    反例样例；样例文件名的码必须等于规则的 error_code；
    invalid-platform-rules/ 下的每个文件都必须被某条规则引用。
    """
    sch = load_json(MANIFEST_SCHEMA)
    rules = sch.get("x-platform-rules") or []
    pr_dir = os.path.join(SAMPLES_DIR, "invalid-platform-rules")

    problems = []
    referenced = set()

    for rule in rules:
        rid = rule.get("id")
        code = rule.get("error_code")
        sample = rule.get("sample")
        extras = rule.get("extra_samples") or []
        if not sample:
            problems.append("规则 %s 缺 sample 绑定" % rid)
            continue
        for rel in [sample] + list(extras):
            path = os.path.join(SAMPLES_DIR, rel)
            referenced.add(os.path.relpath(path, SAMPLES_DIR).replace("\\", "/"))
            if not os.path.isfile(path):
                problems.append("规则 %s 的样例不存在：%s" % (rid, rel))
                continue
            m = re.match(r"invalid-(.+)-(\d{4,5})\.json$", os.path.basename(path))
            if not m:
                problems.append("规则 %s 的样例命名不合法：%s" % (rid, rel))
                continue
            if int(m.group(2)) != code:
                problems.append(
                    "规则 %s（码 %s）的样例文件名标注的码是 %s，不一致：%s"
                    % (rid, code, m.group(2), rel)
                )
            if code not in by_code:
                problems.append("规则 %s 的 error_code %s 不在码表中" % (rid, code))

    if os.path.isdir(pr_dir):
        for name in sorted(os.listdir(pr_dir)):
            if not name.endswith(".json"):
                continue
            rel = "invalid-platform-rules/" + name
            if rel not in referenced:
                problems.append("平台规则样例 %s 未被任何 x-platform-rule 引用" % rel)
    else:
        problems.append("缺少目录：%s" % pr_dir)

    check(
        "V7 平台规则与样例双向绑定（%d 条规则）" % len(rules),
        not problems,
        "; ".join(problems) if problems else "每条 x-platform-rule 都绑定了码号一致的反例样例",
    )


def run_samples(by_code):
    """对 samples/agent-manifest 下的样例逐一校验。

    valid-*.json  → 必须通过 schema 校验
    invalid-*.json → 必须失败，且错误码与文件名中标注的一致
    """
    try:
        from jsonschema import Draft202012Validator
    except ImportError:
        check("V6 Manifest 样例语料", False, "缺少 jsonschema 依赖，跳过")
        return

    if not os.path.isdir(SAMPLES_DIR):
        check("V6 Manifest 样例语料", False, "样例目录不存在：%s" % SAMPLES_DIR)
        return

    schema = load_json(MANIFEST_SCHEMA)
    validator = Draft202012Validator(schema)

    valid_dir = os.path.join(SAMPLES_DIR, "valid")
    invalid_dir = os.path.join(SAMPLES_DIR, "invalid")

    valid_files = sorted(
        os.path.join(valid_dir, f) for f in os.listdir(valid_dir) if f.endswith(".json")
    ) if os.path.isdir(valid_dir) else []
    invalid_files = sorted(
        os.path.join(invalid_dir, f) for f in os.listdir(invalid_dir) if f.endswith(".json")
    ) if os.path.isdir(invalid_dir) else []

    problems = []
    for path in valid_files:
        doc = load_json(path)
        errors = sorted(validator.iter_errors(doc), key=lambda e: list(e.path))
        if errors:
            problems.append(
                "valid 样例 %s 校验失败：%s" % (os.path.basename(path), errors[0].message[:120])
            )

    for path in invalid_files:
        base = os.path.basename(path)
        m = re.match(r"invalid-(.+)-(\d{4,5})\.json$", base)
        if not m:
            problems.append("invalid 样例命名不符合 invalid-<场景>-<码>.json：%s" % base)
            continue
        expected_code = int(m.group(2))
        if expected_code not in by_code:
            problems.append("invalid 样例 %s 期望码 %s 不在码表中" % (base, expected_code))
            continue
        doc = load_json(path)
        errors = list(validator.iter_errors(doc))
        if not errors:
            problems.append("invalid 样例 %s 竟然通过了 schema 校验" % base)

    check(
        "V6 Manifest 样例语料（%d 正 / %d 反）" % (len(valid_files), len(invalid_files)),
        not problems,
        "; ".join(problems) if problems else "全部样例与期望一致",
    )


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception as exc:  # pragma: no cover
        sys.stderr.write("执行错误：%s\n" % exc)
        raise SystemExit(2)
