# Manifest 样例语料

> `agent-manifest.schema.json` 的正反例语料：每一份样例都对应一条明确的规则或字段约束。

**真源状态**：样例的**期望结论**由本文档给出；
**真源文件**是 [`../agent-manifest.schema.json`](../agent-manifest.schema.json)。

---

## 1. 语料组织方式

```
docs/contracts/samples/
├── README.md                        ← 本文件
└── agent-manifest/
    ├── valid/                       ← 合法样例：JSON Schema 必须通过（0 错误）
    │   ├── valid-minimal.json
    │   ├── valid-full.json
    │   ├── valid-adapter-mode.json
    │   ├── valid-streaming-async.json
    │   ├── valid-native-oauth2.json
    │   ├── valid-prerelease-version.json
    │   └── valid-schema-1.0-auth-without-secret-ref.json
    │
    ├── invalid/                     ← 结构错误样例：JSON Schema 必须拒绝（≥1 错误）
    │   └── invalid-<场景>-<错误码>.json   （30 份）
    │
    └── invalid-platform-rules/      ← 平台规则违规样例：结构合法，但违反平台规则
        └── invalid-<场景>-<错误码>.json   （7 份）
```

> **`invalid/` 与 `invalid-platform-rules/` 的区别是本质区别**：
>
> | 目录                      | JSON Schema 校验结果  | 谁拒绝它                                                                             |
> | ------------------------- | --------------------- | ------------------------------------------------------------------------------------ |
> | `invalid/`                | **拒绝**（≥1 个错误） | `agent-manifest.schema.json` 的 `allOf` / `pattern` / `required` / `enum` 等内建约束 |
> | `invalid-platform-rules/` | **通过**（0 错误）    | **平台校验器**（跨字段比较、唯一性、图算法——JSON Schema 表达力不足）                 |
>
> 因此 `invalid-platform-rules/` 目录**不参与** `verify-contracts.py --samples` 校验：
> 校验器对 `invalid/` 的判定是"必须失败"，若把平台规则样例混进去会导致假失败。
> 平台规则样例的判定方式见 §4。

### 命名规则

`invalid-<场景>-<错误码>.json`，其中：

- **错误码是纯数字**（不带下划线、不带常量名），例如 `invalid-missing-capabilities-20001.json`；
- 数字必须与 [`../error-codes.yaml`](../error-codes.yaml) 中的 `code` 完全一致，
  且是该样例**实际预期**的语义码；
- 场景部分用小写连字符描述**被破坏的那一条约束**。

### 根目录副本

`agent-manifest/` 根目录下另有与上述三个子目录**内容逐字节一致**的同名副本，
用于让文档与 `x-examples` 的相对路径可以直接命中文件。
**子目录是 CI 校验入口，根目录副本是引用镜像**；二者不一致时以子目录为准。
重新生成副本：

```bash
cd docs/contracts/samples/agent-manifest
cp valid/*.json invalid/*.json invalid-platform-rules/*.json .
```

---

## 2. 一键运行校验

在**仓库根目录**执行：

```bash
python docs/contracts/verify-contracts.py --samples
```

该命令会跑完 6 组检查（V1 码表唯一性、V2 `code → HTTP` 是函数、V3 双向交叉引用、
V4 Schema 规则码合法、V5 真源镜像无漂移、V6 Manifest 样例语料），
并以退出码 `0` 表示全部 PASS。

只看样例语料一项，可直接用 `jsonschema` 复核：

```bash
python - <<'PY'
import json, os
from jsonschema import Draft202012Validator

BASE = "docs/contracts/samples/agent-manifest"
schema = json.load(open("docs/contracts/agent-manifest.schema.json", encoding="utf-8"))
v = Draft202012Validator(schema)

def scan(sub, expect_pass):
    problems = []
    d = os.path.join(BASE, sub)
    for f in sorted(os.listdir(d)):
        if not f.endswith(".json"):
            continue
        doc = json.load(open(os.path.join(d, f), encoding="utf-8"))
        errs = list(v.iter_errors(doc))
        if (len(errs) == 0) != expect_pass:
            problems.append(f)
    return problems

print("valid  应通过 :", scan("valid", True))
print("invalid 应拒绝 :", scan("invalid", False))
print("platform 应通过:", scan("invalid-platform-rules", True))
PY
```

依赖：`pip install jsonschema pyyaml`。

---

## 3. 合法样例（`valid/`，7 份）

| 样例                                            | 覆盖点                                                                                                                                                                          | 期望结论           |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `valid-minimal.json`                            | 最小可用 Manifest：`native` 模式 + `api_key` 认证 + 单能力 + 非流式非异步                                                                                                       | **通过**（0 错误） |
| `valid-full.json`                               | 全字段：vendor/tags/owner_team、`max_payload_bytes`、`dependencies[]`、`capability_max_concurrency`、`otel_endpoint`、`lifecycle`、`metadata`                                   | **通过**           |
| `valid-adapter-mode.json`                       | `contract_mode=adapted` + `runtime.adapter` + `adapter_config`（R-06 的正确写法）                                                                                               | **通过**           |
| `valid-streaming-async.json`                    | `runtime.streaming=true` / `async_task=true` 且能力级 `supports_stream` / `supports_async` 同步开启（R-04 / R-05 的正确写法）                                                   | **通过**           |
| `valid-native-oauth2.json`                      | `auth.type=oauth2` 分支：`token_url` + `secret_ref` + `scopes`                                                                                                                  | **通过**           |
| `valid-prerelease-version.json`                 | `agent.version` 为预发布版本 `1.2.0-rc.1`，并带 `lifecycle` 日期                                                                                                                | **通过**           |
| `valid-schema-1.0-auth-without-secret-ref.json` | **`schema_version=1.0` 的承载式出向认证**：`auth` 只有 `type` + `header`，**没有** `secret_ref`（1.0 不使用引用式认证，见 [`../version-compat.md`](../version-compat.md) §2.1） | **通过**           |

---

## 4. 结构错误样例（`invalid/`，30 份）

全部**必须被 JSON Schema 拒绝**。下表给出文件名中的错误码与被破坏的约束。

| 样例                                                       | 错误码  | 被破坏的约束                                                                             | 首个校验错误               |
| ---------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------- | -------------------------- |
| `invalid-missing-capabilities-20001.json`                  | `20001` | 顶层必填缺 `capabilities`                                                                | `required`                 |
| `invalid-empty-capabilities-20001.json`                    | `20001` | `capabilities` `minItems: 1`                                                             | `minItems`                 |
| `invalid-capabilities-too-many-20001.json`                 | `20001` | `capabilities` `maxItems: 50`                                                            | `maxItems`                 |
| `invalid-capability-missing-output-schema-20001.json`      | `20001` | 能力必填缺 `output_schema`                                                               | `required`                 |
| `invalid-missing-agent-version-20001.json`                 | `20001` | `agent` 必填缺 `version`                                                                 | `required`                 |
| `invalid-missing-invoke-path-20001.json`                   | `20001` | `runtime` 必填缺 `invoke_path`                                                           | `required`                 |
| `invalid-unknown-field-20001.json`                         | `20001` | 顶层 `additionalProperties: false`                                                       | `additionalProperties`     |
| `invalid-adapter-config-not-object-20001.json`             | `20001` | `runtime.adapter_config` 必须是 object                                                   | `type`                     |
| `invalid-bad-agent-name-20001.json`                        | `20001` | `agent.name` 正则 `^[a-z][a-z0-9-]{1,63}$`                                               | `pattern`                  |
| `invalid-agent-name-too-long-20001.json`                   | `20001` | `agent.name` 超过 64 字符                                                                | `pattern`                  |
| `invalid-bad-capability-name-20001.json`                   | `20001` | 能力名正则 `^[a-z][a-z0-9_]{1,63}$`（此处用了大写与连字符）                              | `pattern`                  |
| `invalid-bad-env-name-20001.json`                          | `20001` | `project.environment` 正则                                                               | `pattern`                  |
| `invalid-bad-project-id-20001.json`                        | `20001` | `project_id` 正则 `^prj_[0-9A-HJKMNP-TV-Z]{26}$`                                         | `pattern`                  |
| `invalid-bad-version-semver-20001.json`                    | `20001` | `agent.version` 必须为完整 SemVer（此处 `1.0`）                                          | `pattern`                  |
| `invalid-bad-secret-ref-format-20001.json`                 | `20001` | `secret_ref` 必须是 `secret://<scope>/<id>/<name>`                                       | `pattern`                  |
| `invalid-bad-auth-type-20001.json`                         | `20001` | `auth.type` 枚举 + `auth` 的 `oneOf` 四分支                                              | `oneOf`                    |
| `invalid-bad-base-url-scheme-20001.json`                   | `20001` | `base_url` 必须以 `http(s)://` 开头                                                      | `pattern`                  |
| `invalid-bad-health-path-not-absolute-20001.json`          | `20001` | `health_path` 必须以 `/` 开头                                                            | `pattern`                  |
| `invalid-timeout-too-large-20001.json`                     | `20001` | `runtime.timeout_ms` 上限 600000                                                         | `maximum`                  |
| `invalid-heartbeat-interval-too-small-20001.json`          | `20001` | `heartbeat_interval_sec` 下限 10                                                         | `minimum`                  |
| `invalid-offline-timeout-below-schema-min-20001.json`      | `20001` | `offline_timeout_sec` 下限 20（**注意**：这是 schema 下限，R-01 的跨字段比较是另一回事） | `minimum`                  |
| `invalid-input-schema-not-object-20007.json`               | `20007` | `input_schema.type` 必须为 `object`                                                      | `const`                    |
| `invalid-schema-version-unsupported-20016.json`            | `20016` | `schema_version` 枚举只允许 `1.0` / `1.1`                                                | `enum`                     |
| `invalid-contract-mode-invalid-20015.json`                 | `20015` | `contract_mode` 枚举只允许 `native` / `adapted`                                          | `enum`                     |
| `invalid-contract-mode-adapted-without-adapter-20015.json` | `20015` | **R-06**：`adapted` 必须声明 `runtime.adapter`                                           | `required`                 |
| `invalid-auth-none-in-prod-20001.json`                     | `20001` | **R-02**：`auth.type=none` 仅允许非 `prod`                                               | `not`（`allOf` 内建）      |
| `invalid-prod-with-http-url-20001.json`                    | `20001` | **R-08**：`prod` 强制 `https`                                                            | `pattern`（`allOf` 内建）  |
| `invalid-streaming-false-but-cap-stream-true-20001.json`   | `20001` | **R-04**：运行时不支持流式 ⇒ 能力也不支持                                                | `const`（`allOf` 内建）    |
| `invalid-async-false-but-cap-async-true-20001.json`        | `20001` | **R-05**：运行时不支持异步 ⇒ 能力也不支持                                                | `const`（`allOf` 内建）    |
| `invalid-schema-1.1-auth-missing-secret-ref-20001.json`    | `20001` | **R-12**：`schema_version=1.1` 的出向认证必须引用 `secret_ref`（1.1 = 引用式）           | `required`（`allOf` 内建） |

---

## 5. 平台规则违规样例（`invalid-platform-rules/`，7 份）

这些样例**通过** JSON Schema 校验，但**违反平台规则**，由平台校验器拒绝。
它们不参与 `--samples` 校验。

| 样例                                               | 错误码  | 违反的平台规则 | 违反原因                                                                |
| -------------------------------------------------- | ------- | -------------- | ----------------------------------------------------------------------- |
| `invalid-offline-timeout-too-small-20001.json`     | `20001` | **R-01**       | `offline_timeout_sec (30) < heartbeat_interval_sec × 2 (60)`            |
| `invalid-duplicate-capability-name-20006.json`     | `20006` | **R-03**       | 同一 Manifest 内两个能力同名 `review_contract`                          |
| `invalid-self-dependency-20017.json`               | `20017` | **R-09**       | `dependencies[0].agent_name == agent.name`（自依赖）                    |
| `invalid-protocol-mismatch-20001.json`             | `20001` | **R-07**       | `protocol=http` 但 `base_url` 以 `https://` 开头                        |
| `invalid-dependency-capability-missing-20017.json` | `20017` | 依赖解析       | 依赖的能力在目标智能体上不存在                                          |
| `invalid-agent-name-conflict-20005.json`           | `20005` | **R-10**       | 与 `invalid-agent-name-conflict-peer-20005.json` 构成**同租户**同名冲突 |
| `invalid-agent-name-conflict-peer-20005.json`      | `20005` | **R-10**       | 与上一份**跨项目**同名：唯一性作用域是**租户**而非项目（C-06）          |

**如何验证平台规则样例**：它们不参与 `--samples`，需要用平台校验器（或人工比对）
确认被拒。可用一个快速断言检查"结构合法但规则违规"：

```bash
python - <<'PY'
import json, os
from jsonschema import Draft202012Validator

BASE = "docs/contracts/samples/agent-manifest/invalid-platform-rules"
v = Draft202012Validator(
    json.load(open("docs/contracts/agent-manifest.schema.json", encoding="utf-8"))
)
for f in sorted(os.listdir(BASE)):
    if not f.endswith(".json"):
        continue
    doc = json.load(open(os.path.join(BASE, f), encoding="utf-8"))
    errs = list(v.iter_errors(doc))
    assert not errs, (f, errs[0].message)
    print(f, "-> 结构合法（由平台校验器拒绝）")
PY
```

---

## 6. 样例中使用的标识符

| 标识符                           | 值     | 用途                     |
| -------------------------------- | ------ | ------------------------ |
| `prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8` | 项目 A | 主样例的项目             |
| `prj_2K8QF3M5T7X9B1C3D5F7H9J2M4` | 项目 B | 名称冲突样例的对照项目   |
| `tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8`  | 租户   | `secret_ref` 的 scope 段 |

ID 均为 `<前缀>_<26 位 ULID>`（Crockford Base32，字符集 `0-9 A-Z` 去掉 `I L O U`），
符合 [`../../glossary.md`](../../glossary.md) §7 的前缀表。

---

## 7. 语料维护约定

| 约定                       | 说明                                                                 |
| -------------------------- | -------------------------------------------------------------------- |
| **不新增**语义重复的样例   | 一个约束一份样例；新约束才新增样例                                   |
| **文件名即断言**           | `invalid-<场景>-<码>.json` 中的码 = 该样例的**实际预期码**           |
| **改动必须同步三处**       | 修改任一子目录中的样例后，必须重新执行 §1 的 `cp` 命令同步根目录副本 |
| **样例必须真实可用**       | ID 满足正则、字段值合法（除被测约束外），不得用占位符                |
| **平台规则样例独立成目录** | 不得混入 `invalid/`，否则会让 `--samples` 出现假失败                 |
