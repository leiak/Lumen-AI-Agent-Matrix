# 密钥与配置

> 6 层配置继承与合并算法、`secret_ref` 语法、Secret 服务、KMS / 信封加密、凭据轮换双活窗口与 ETag 增量拉取的**唯一真源**。

**真源状态**：本文档是「配置合并算法」「`secret_ref` 语法」「信封加密流程」「轮换双活窗口」的唯一真源；表结构引用 [database-ddl.sql](../data/database-ddl.sql)，Manifest 字段引用 [agent-manifest.schema.json](../contracts/agent-manifest.schema.json)，密钥服务的环境变量引用 [配置清单 §8](../operations/config-env.md)。

## 相关

- [认证与安全](./auth-security.md) —— 凭证生命周期、出向请求签名
- [角色与权限](./roles-permissions.md) —— `config:read` / `config:write` 权限点
- [限流与配额](./rate-quota.md) —— 配额与配置的关系
- [威胁模型](./threat-model.md) —— 密钥泄漏路径与残余风险
- [数据保留与脱敏](./data-retention-and-masking.md) —— 密钥材料不得进入日志与审计
- [ADR-0006 认证方案](../adr/0006-authentication-scheme.md) —— 信封加密裁决（C-15）

---

## 1. 配置 6 层继承（C-26）

平台有 **6 个配置作用域**，层级顺序即优先级**从低到高**：

| 层序      | `scope_type`  | `scope_id` 取值 | 典型内容                     | 写入入口                                                   |
| --------- | ------------- | --------------- | ---------------------------- | ---------------------------------------------------------- |
| 1（最低） | `platform`    | 平台标识        | 全平台默认参数               | 平台运维（内部通道）                                       |
| 2         | `tenant`      | `tn_...`        | 租户级默认值                 | 租户管理员（内部通道）                                     |
| 3         | `project`     | `prj_...`       | 项目级参数                   | `PUT /v1/agents/{agent_id}/config` 之外的运维通道          |
| 4         | `environment` | `env_...`       | 环境差异（如 `prod` 的超时） | 运维通道                                                   |
| 5         | `deployment`  | `dep_...`       | 部署级参数与灰度开关         | **`putAgentConfig`（`PUT /v1/agents/{agent_id}/config`）** |
| 6（最高） | `instance`    | `inst_...`      | 实例级参数                   | 智能体自身运行时写入                                       |

> **规则 SC-01**：层级顺序**从低到高**为 `platform → tenant → project → environment → deployment → instance`。后者覆盖前者。
>
> **规则 SC-02**：`PUT /v1/agents/{agent_id}/config` 写入的是**部署层**（`scope_type='deployment'`）配置项（OpenAPI 描述明确）。该接口**不**写其他任何层。

### 1.1 存储

```sql
CREATE TABLE agent_config_items (
  id          TEXT PRIMARY KEY CHECK (id ~ '^cfg_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  scope_type  TEXT NOT NULL
                CHECK (scope_type IN ('platform','tenant','project','environment',
                                      'deployment','instance')),
  scope_id    TEXT NOT NULL,
  key         TEXT NOT NULL,
  value_json  JSONB NOT NULL,
  version     INT NOT NULL DEFAULT 1,
  created_by  TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_agent_config_items UNIQUE (tenant_id, scope_type, scope_id, key)
);
```

> **规则 SC-03**：同一 `(tenant_id, scope_type, scope_id, key)` 唯一——一个作用域内一个键只有一条记录，**不存在"多条按 version 取最新"**的语义。`version` 列记录的是**该条记录的更新次数**，不是历史版本链。

### 1.2 配置视图的锚点（C-144）

`getAgentConfig` / `putAgentConfig` 的路径是 `/v1/agents/{agent_id}/config`——**路径里没有部署**。
但六层继承里**部署层与实例层是逐部署 / 逐实例的**（SC-01 / SC-02）：
同一个智能体在 dev 与 prod 各有一条部署，两条部署的部署层配置**互不相同**。
于是「这个智能体的配置」必须先有**锚点**，否则它是个**没有答案**的问题。

| 项                     | 规则                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------ |
| 锚点参数               | **可选**查询参数 `deployment_id`                                                     |
| 给了 `deployment_id`   | 锚定那一条部署；**不存在**或**不属于该智能体** → `10004 NOT_FOUND`                   |
| 没给 · 可见部署 0 条   | 兜底视图：`scope='agent'`，**只**合并 platform + tenant 两层                         |
| 没给 · 可见部署 1 条   | 用它：`scope='deployment'`                                                           |
| 没给 · 可见部署 ≥ 2 条 | `10001 INVALID_PARAM` + `details.field='deployment_id'`                              |
| 可见范围               | **用户主体**按**项目**收紧（只看自己是成员的项目里的部署）；**机器主体**不按项目过滤 |

> **规则 SC-32**：配置视图**锚定在部署上**。`deployment_id` 是**可选**查询参数；缺省时按
> **调用方可见范围内**该智能体的部署条数解析——**0 条** → 兜底视图（`scope='agent'`、
> `scope_id=agent_id`，**只**合并 platform + tenant 两层，其余四层**不参与**）；
> **1 条** → 用它（`scope='deployment'`、`scope_id=deployment_id`）；
> **≥ 2 条** → `10001 INVALID_PARAM` + `details.field='deployment_id'`。
> **不得**"随便挑一条"——挑错会把另一个环境的配置当成当前配置发下去，
> 而智能体会照着它改自己的行为。
>
> **规则 SC-33**：视图字段的口径是固定的：`scope` 闭集 = **`agent` / `deployment`**
> （**不是** `environment` / `project` / `global`——部署层配置是**逐部署**的，
> 没有"环境级视图"这种东西）；`scope_id` 相应是 `agent_id` 或 `deployment_id`；
> `version` = **参与合并的所有行 `version` 之和**（SC-03 的 `version` 是该行的更新次数，
> 合计即"这份配置被改过多少次"）；`updated_at` = 参与行的**最新** `updated_at`；
> **一行都没有时不返回该键**（键**缺席**，不是空串、不是当前时间）。
>
> **规则 SC-34**：配置端点（B 类）的**归属反查分两级**——Guard **之前**把归属项目反查出来
> 填进 `ctx.project_id`（用户的角色挂在项目上，没有项目就无从判权限），
> **鉴权之后**在用例里解析锚点。因此 [api-index.md AI-24](../contracts/api-index.md)
> 的「B 类 `ctx.project_id` 恒为空串」对这两个端点**有例外**：
> **用户主体**被填充成反查到的项目 id，**机器主体**仍是空串（它没有项目上下文，也跳过 RBAC）。
> 用户主体按**项目**收紧可见范围——智能体是**租户级目录对象**，
> 一个只在 A 项目有权限的用户绝不能读到 B 项目的部署层配置。
>
> **规则 SC-35**：`PUT` 是**部分覆盖**——请求体形如 `{"items": {...}}`；
> **没出现的键不动**（配置是**共享**的，整替换会抹掉别人刚写的键），
> **显式 `null` 删除**该键（SC-05；以 **JSON `null` 墓碑**落库——
> `value_json` 是 `NOT NULL`，写不了 SQL `NULL`）；
> `items` **至少一个键**（空对象不构成一次写入，却会照样留下审计行与事件，
> 让"这次配置动过"这件事变得不真实）；顶层**不接受未知字段**。

---

## 2. 合并算法

### 2.1 规则

| 项       | 规则                                     |
| -------- | ---------------------------------------- |
| 遍历顺序 | 按 §1 的 1 → 6 顺序逐层叠加              |
| 合并方式 | **deep-merge**（递归合并对象）           |
| **数组** | **整体替换**，**不按索引合并**           |
| 标量     | 高层非 `null` 值覆盖低层值               |
| `null`   | 高层的 `null` **覆盖**低层值（显式置空） |
| 删除键   | 高层写 `null` 即视为删除该键             |
| 输出     | 合并后的单一 JSON 对象                   |

> **规则 SC-04**：**数组整体替换**。低层 `["a","b"]`、高层 `["c"]` 的结果是 `["c"]`，**不是** `["c","b"]`。
>
> **规则 SC-05**：高层 `null` 覆盖低层值并**删除该键**（输出中不出现该键）。这与"低层无该键、高层为 null"的结果一致——输出中都没有该键。
>
> **规则 SC-06**：deep-merge 只对 **JSON object** 递归。若某层该键的值不是 object（是数组或标量），直接整体替换，不做类型混合。

### 2.2 伪代码

```typescript
function deepMerge(base: Json, over: Json): Json {
  if (!isObject(base) || !isObject(over)) return over; // 数组 / 标量 → 整体替换
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (v === null) {
      delete out[k];
      continue;
    } // SC-05
    out[k] = k in out ? deepMerge(out[k], v) : v; // SC-04 / SC-06
  }
  return out;
}

// 主流程
function resolveConfig(ctx, agentId, deploymentId, instanceId): Json {
  const layers = [
    ["platform", PLATFORM_ID],
    ["tenant", ctx.tenantId],
    ["project", ctx.projectId],
    ["environment", envId],
    ["deployment", deploymentId],
    ["instance", instanceId],
  ];
  let merged = {};
  for (const [scopeType, scopeId] of layers) {
    const items = loadConfigItems(ctx.tenantId, scopeType, scopeId); // 单键一行
    merged = deepMerge(merged, buildObject(items)); // 同层多键 → 一个对象
  }
  return merged;
}
```

> **规则 SC-07**：同层内的多条 `agent_config_items` 记录先聚合成**一个对象**再参与合并；不同记录之间不存在覆盖关系（键唯一）。
>
> **规则 SC-08**：**所有 6 层都要参与**，即使某层为空。跳过空层会改变"高层 `null` 删除键"的语义（若低层有键而中间层为空，合并结果必须仍能删除该键）。

### 2.3 示例

| 层          | 值                                                       | 合并结果                                                                     |
| ----------- | -------------------------------------------------------- | ---------------------------------------------------------------------------- |
| platform    | `{"timeout_ms":30000,"retry":{"max":3},"tags":["base"]}` | —                                                                            |
| tenant      | `{"timeout_ms":60000,"retry":{"backoff_ms":200}}`        | `{"timeout_ms":60000,"retry":{"max":3,"backoff_ms":200},"tags":["base"]}`    |
| project     | `{"tags":["p1","p2"]}`                                   | `{"timeout_ms":60000,"retry":{"max":3,"backoff_ms":200},"tags":["p1","p2"]}` |
| environment | `{"retry":null}`                                         | `{"timeout_ms":60000,"retry":{"max":3},"tags":["p1","p2"]}`                  |
| deployment  | `{"timeout_ms":10000}`                                   | `{"timeout_ms":10000,"retry":{"max":3},"tags":["p1","p2"]}`                  |
| instance    | `{"retry":{"max":0}}`                                    | `{"timeout_ms":10000,"retry":{"max":0},"tags":["p1","p2"]}`                  |

要点：

- `tags` 从 `["base"]` → `["p1","p2"]`，是**整体替换**，不是 `["p1","p2","base"]`（SC-04）。
- environment 层的 `"retry": null` 删除了 `retry` 整个键（SC-05），随后 instance 层的 `retry` 是新对象，不是与旧值合并。
- `timeout_ms` 被 project → environment（未含）→ deployment 逐层覆盖，最终为 `10000`。

---

## 3. `secret_ref` 语法

### 3.1 格式

```
secret://<scope>/<id>/<name>
```

| 段      | 取值                                                                 | 说明                |
| ------- | -------------------------------------------------------------------- | ------------------- |
| `scope` | `platform` \| `tenant` \| `project` \| `environment` \| `deployment` | 密钥的作用域        |
| `id`    | `[A-Za-z0-9_.:-]+`                                                   | 该作用域下的对象 ID |
| `name`  | `[A-Za-z0-9_.:-]+`                                                   | 密钥名              |

示例（来自 [glossary.md](../glossary.md) §9）：

```
secret://project/prj_xxx/openai_key
```

> **规则 SC-09**：`secret_ref` 的 `scope` **不含** `instance`（只有 5 个取值）。实例级密钥通过 `deployment` 作用域 + 实例标识间接定位，或由部署层配置引用。
>
> **规则 SC-10**：`secret_ref` 是**引用**，不是密钥本体。Manifest 与配置项中**只允许**出现 `secret_ref`，不允许出现密钥明文。
>
> **规则 SC-11**：`secret_ref` 出现在日志 / 审计 / 错误详情中时，**只允许**记录 `scope` 与 `id`，`name` 段必须打码（[审计事件 §6](../platform/audit-events.md) 规则 A-14 / A-16）。

### 3.2 解析与授权

解析 `secret_ref` 时必须校验：

| 校验                         | 失败处理                                                |
| ---------------------------- | ------------------------------------------------------- |
| 语法匹配正则                 | `10001 INVALID_PARAM`，`details.field='secret_ref'`     |
| `scope` 在闭集内             | 同上                                                    |
| `id` 存在且**属于当前租户**  | `50007 SECRET_UNAVAILABLE`（503），`details.secret_ref` |
| 调用方有权读取该作用域的密钥 | `40004 ROLE_FORBIDDEN`                                  |

> **规则 SC-12**：解析 `secret_ref` 时**必须**校验目标密钥所属租户 = `ctx.tenantId`。`scope=platform` 的密钥是例外——它由平台运维统一管理，租户级调用方**不得**直接引用。

### 3.3 Manifest 中的 `auth` 段

`secret_ref` 是否必填**由 Manifest 版本决定**（R-12），而不是由 `auth.type` 决定：

| 分支      | `schema_version=1.0`（**承载式**）            | `schema_version=1.1`（**引用式**）  | 可选     |
| --------- | --------------------------------------------- | ----------------------------------- | -------- |
| `api_key` | `type` / `header`（**不含 `secret_ref`**）    | `type` / `header` / `secret_ref`    | —        |
| `oauth2`  | `type` / `token_url`（**不含 `secret_ref`**） | `type` / `token_url` / `secret_ref` | `scopes` |
| `mtls`    | `type`（**不含 `secret_ref`**）               | `type` / `secret_ref`               | `ca_ref` |
| `none`    | `type`                                        | `type`                              | —        |

`secret_ref` 的正则：`^secret://(platform|tenant|project|environment|deployment)/[A-Za-z0-9_.:-]+/[A-Za-z0-9_.:-]+$`。

**承载式（1.0）怎么拿密钥**：Manifest 不引用密钥服务，密钥由**平台自持**。
解析器取该智能体名下**最新一条 `active` 出向凭证**（按 `auth.type` 过滤类型），
解密后注入 `auth.header`。约束仍然生效——查询始终带 `tenant_id` + `agent_id`，
**不会**跨租户或跨智能体取到别人的密钥。
多条 `active` 并存时（轮换双活窗口）取最新一条，因此**轮换期间新旧两把密钥都须被接受**。

**引用式（1.1）怎么拿密钥**：按 `secret_ref` **精确解析**
（租户 + 智能体 + 引用 + 类型四重匹配），解析不到 → `20003 CREDENTIAL_INVALID`（HTTP 401）。

两种形态的完整落地点见 [`version-compat.md` §2.1.1](../contracts/version-compat.md)。

> **规则 SC-13**：`auth.type=none` 仅允许非 `prod` 环境（R-02）；`prod` 强制 `https`（R-08）。
>
> **规则 SC-14**：`schema_version=1.0` 的 Manifest 视为 `native` 模式且 `auth` **不使用** `secret_ref`（[ADR-0007](../adr/0007-dual-contract-mode-native-and-adapted.md)）；此时出向凭证走**承载式**解析（取该智能体最新 active 凭证），不走引用式解析。

---

## 4. Secret 服务与 KMS / 信封加密

### 4.1 三层存储形态

| 形态     | 用途                          | 存储                                               |
| -------- | ----------------------------- | -------------------------------------------------- |
| 明文     | 仅在创建 / 轮换响应中下发一次 | **不落库**                                         |
| 单向哈希 | 入向凭证（智能体 → 平台）     | `agent_credentials_inbound.key_hash`（argon2id）   |
| 信封密文 | 出向凭证（平台 → 智能体）     | `agent_credentials_outbound.ciphertext` + `kek_id` |

### 4.2 信封加密流程

```
                        ┌──────────────────────────────────┐
                        │  KMS / Vault (KMS_VAULT_TRANSIT_KEY=agentvisor-kek)
                        │  KEK：主密钥，永不离开 KMS
                        └──────────────────────────────────┘
                                     │
              ① 生成 DEK（数据密钥）    │  ③ 用 DEK 加密密钥本体
                     ↓                │        ↓
        ┌────────────────────────┐    │   ciphertext (BYTEA)
        │ DEK（每次 / 每次轮换）  │────┘        │
        └────────────────────────┘             │
                     │                          │
        ② 用 KEK 包裹 DEK → 得到 wrapped_dek   │
                     │                          │
                     └──────┬───────────────────┘
                            ↓
        agent_credentials_outbound:
          ciphertext  = DEK(密钥本体)
          kek_id      = KEK 标识
          secret_ref  = 指向密钥服务的引用
```

| 项               | 规则                                                                                                     |
| ---------------- | -------------------------------------------------------------------------------------------------------- |
| KEK              | `KMS_VAULT_TRANSIT_KEY`（默认 `agentvisor-kek`）。**永不离开 KMS**                                       |
| KEK 轮换         | `KMS_KEY_ROTATION_DAYS`（默认 **90** 天）                                                                |
| DEK 轮换         | `KMS_DEK_ROTATION_DAYS`（默认 **30** 天）                                                                |
| 密文与主密钥分离 | `ciphertext` 与 `kek_id` 是**两列**，KEK 轮换不需要重加密全部业务密文                                    |
| 解密缓存         | `KMS_KEY_CACHE_TTL_SEC`（默认 `300` 秒）                                                                 |
| 不可用           | KMS / Vault 不可用或 `secret_ref` 解析失败 → `50007 SECRET_UNAVAILABLE`（**503**），`details.secret_ref` |

> **规则 SC-15**：KMS 不可用时**不得**降级为"用旧缓存硬解"，直接返回 `50007`（[配置清单 §8](../operations/config-env.md)）。
>
> **规则 SC-16**：KEK 与 DEK 的轮换周期**由配置驱动**，不硬编码在业务代码里。

### 4.3 两张凭证表（C-15）

| 项                     | `agent_credentials_inbound`        | `agent_credentials_outbound`       |
| ---------------------- | ---------------------------------- | ---------------------------------- |
| 持有方                 | **智能体**                         | **平台**                           |
| `type`（**存储**集合） | `api_key` \| `mtls` \| `bootstrap` | `api_key` \| `oauth2` \| `mtls`    |
| `type`（**签发**集合） | **仅 `api_key`**（AS-27）          | `api_key` \| `oauth2` \| `mtls`    |
| `scope`                | `agent` \| `tenant`                | —                                  |
| 密钥材料               | `key_hash`（argon2id，单向）       | `ciphertext`（BYTEA）+ `kek_id`    |
| `secret_ref`           | 无                                 | **有**（指向密钥服务）             |
| `key_prefix`           | 有（展示用，如 `ak_live_ab12`）    | 有                                 |
| `rotated_from`         | 自引用，指向被轮换的上一把         | 自引用                             |
| `status`               | `active` \| `revoked` \| `expired` | `active` \| `revoked` \| `expired` |

> **存储集合 ≠ 签发集合**（C-82）：表**能存**哪些 `type`，与某个端点**能签发**哪些 `type`，
> 是两个问题。`agent_credentials_inbound` 能存 `mtls`（PKI 链路签发的客户端证书）与
> `bootstrap`（租户级自举凭证），但**入向凭证的创建端点只签发 `api_key`**（AS-27 / SC-29）。
> 反过来，`oauth2` 是**出向**类型，永远不会出现在入向凭证里。

> **规则 SC-17**：**入向永不存明文**，**出向永不存明文**（只存密文）。平台内的"明文"只在两处短暂存在：创建 / 轮换响应的序列化瞬间，以及解密后注入出向请求的内存缓冲。
>
> **规则 SC-18**：两表共用 `cred_` ID 前缀但**落在不同表**（[glossary.md](../glossary.md) §7）。
>
> **规则 SC-19**：出向凭证明文**仅在创建 / 轮换响应返回一次**，永不重复下发；列表接口只返回 `key_prefix`。

### 4.4 凭证的创建形态

创建凭证（`POST .../credentials`）按 `direction` 分成两条完全不同的路径。

#### 4.4.1 出向凭证的两种形态

创建出向凭证（`direction=outbound`）时有两条路径：

| 形态                    | 触发条件          | 平台持有密钥 | `secret_ref`                                      | `ciphertext` / `kek_id` | `key_prefix`                                    | 响应里的 `key`         |
| ----------------------- | ----------------- | ------------ | ------------------------------------------------- | ----------------------- | ----------------------------------------------- | ---------------------- |
| **自持**（self-hosted） | 不传 `secret_ref` | **是**       | 平台生成 `secret://tenant/{tid}/credential/{cid}` | 信封密文 + KEK 标识     | `sk_live_ab12`（真实前缀段）                    | **有**，仅本次返回     |
| **托管**（managed）     | 传 `secret_ref`   | **否**       | 调用方给的引用，原样落库                          | **均为 `null`**         | `sk_ref_<4hex>`（由 `sha256(secret_ref)` 派生） | **无**（平台从未持有） |

| 项                      | 规则                                                                                                                              |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 托管形态的用途          | 密钥已在 Vault / 云厂商密钥服务里，平台**只拿引用**去取，不落密文、不参与轮换                                                     |
| 托管形态的轮换          | **不支持**——平台不持有密钥，无从签发新的。调用 `rotate` 返回 `20003`（`reason=secret_managed_credential_rotation_not_supported`） |
| 托管形态的 `key_prefix` | 由 `sha256(secret_ref)` 取前 4 位十六进制派生，**不含 `secret_ref` 的密钥名**（SC-11）                                            |
| 自持形态的轮换          | 平台签发新密钥 → 新密文落库 → 旧密文**立即作废**（出向无双活窗口，SC-22）                                                         |
| `header`                | **只做入参透传，不落库**——权威来源是 Manifest 的 `auth.header`（DDL 无此列）                                                      |
| AAD                     | `${tenant_id}:${credential_id}`——密文被钉死在"哪个租户的哪把凭证"上，换租户/换凭证都解不开                                        |

> **规则 SC-27**：托管形态下 `key_prefix` **不得**包含 `secret_ref` 里的密钥名——审计详情与日志里会出现 `key_prefix`，那等于把密钥名泄进了审计流水。

#### 4.4.2 入向凭证的创建

创建入向凭证（`direction=inbound`）只有**一条**路径：

| 项           | 规则                                                                                                 |
| ------------ | ---------------------------------------------------------------------------------------------------- |
| 平台动作     | 签发一把新的 Agent Key → 落 `key_hash`（argon2id + pepper）+ `key_lookup`（HMAC 反查）+ `key_prefix` |
| 平台**不**做 | 不存明文；**不**引用密钥服务（无 `secret_ref`）；**不**落请求头名（无 `header`）                     |
| `type`       | **只接受 `api_key`**（AS-27）——`mtls` 由 PKI 链路签发、`bootstrap` 由租户级自举链路签发              |
| 明文         | **仅本次**返回（SC-19 / AS-22）；列表只给 `key_prefix`                                               |
| 有效期       | 缺省按 `AUTH_AGENT_KEY_TTL_SEC`（默认 90 天）推导；可显式给 `expires_at`                             |

> **规则 SC-29**：入向凭证的创建端点**拒绝** `secret_ref` 与 `header`——
> 入向凭证的本体在**智能体**手里，平台既不引用密钥服务，也不落请求头名
> （请求头名的权威来源是 Manifest 的 `auth.header`）。传了就是 `10001`，
> `details.field` 分别是 `secret_ref` / `header`。

### 4.5 封装格式（`local` 与 `vault` 完全一致）

两种 KMS 提供方产出的密文**字节级同构**——生产换 KEK 时本地跑出来的历史密文仍然可解：

```text
0        : 0x01                格式版本
1..2     : uint16 BE          wrapped_dek 区长度（含 nonce）
3..      : wrapped_dek 区     nonce(12) | encrypted_dek(32) | tag(16)   —— 用 KEK 包裹
之后     : body 区            nonce(12) | ciphertext_body | tag(16)    —— 用 DEK 加密
```

| 区            | 长度                       | 说明                                           |
| ------------- | -------------------------- | ---------------------------------------------- |
| `wrapped_dek` | `12 + 32 + 16 = 60` 字节   | DEK 被 KEK 包裹；`kek_id` 指向包裹它的那把 KEK |
| `body`        | `12 + len(明文) + 16` 字节 | 密钥本体；`ciphertext_body` 长度 = 明文长度    |

两次加密各用一把**独立随机 nonce**，互不复用；两段尾部 16 字节都是 GCM 认证标签。
AAD 相同，标签不匹配即判定密文被篡改 → `50001`（数据完整性问题，重试无意义）。

> **规则 SC-28**：`KMS_PROVIDER=local` 时主密钥文件内容是 **64 位十六进制**或 **base64**，解码后必须恰好 32 字节；
> 读不到 / 长度不对 → `50007 SECRET_UNAVAILABLE`（503）。**不得**降级为"用内存里的旧 KEK 硬解"。

---

## 5. 凭据轮换与双活窗口

### 5.1 双活窗口

| 项       | 规则                                                                                                                                      |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 端点     | `POST /v1/projects/{project_id}/agents/{agent_id}/credentials/{cred_id}/rotate`                                                           |
| 方向判定 | 请求体**没有** `direction`——由**凭证目录**查到的 `direction` 决定；凭证不存在 → `10004 NOT_FOUND`                                         |
| 适用范围 | **只对入向凭证**（智能体持有的 Agent Key）成立；出向凭证**没有**双活窗口（SC-22）                                                         |
| 窗口长度 | **倍数 × `heartbeat_interval_sec`**（倍数 = `AUTH_CREDENTIAL_GRACE_MULTIPLIER`，默认 `2`）                                                |
| 心跳来源 | **当前活跃版本**（`agents.latest_active_version_id`）的 Manifest `health.heartbeat_interval_sec`（真源，C-49）                            |
| 窗口内   | 新旧凭证**均有效**                                                                                                                        |
| 窗口后   | 旧凭证**自动失效**（`status='expired'`）                                                                                                  |
| 窗口落库 | **不改 `status`、不加状态位**——把旧凭证的 `expires_at` **缩短**到 `min(原 expires_at, grace_until)`；窗口过后按 `expires_at` **惰性收敛** |
| 寿命继承 | 新凭证**继承**旧凭证的 `expires_at`（原本永不过期就继续永不过期）——轮换既不延长也不缩短寿命                                               |
| 出向轮换 | 旧密文**立即作废**（`status='revoked'`），新密文立即生效；`grace_until` **恒为空**                                                        |
| 原子性   | 轮换是**一个事务**：旧凭证作废 + 新凭证落库要么都成功要么都失败                                                                           |
| 响应     | 新凭证 `key`（明文，**仅本次**）+ `grace_until`（ISO 8601，出向恒为空）                                                                   |
| 轮换链   | `rotated_from` 指向被轮换的上一把凭证，可追溯                                                                                             |

> **规则 SC-20**：双活窗口的倍数由 `AUTH_CREDENTIAL_GRACE_MULTIPLIER` 承载，**不硬编码**。
>
> **规则 SC-21**：窗口长度必须 **≥ 2 倍心跳间隔**，否则智能体在窗口内会因换钥而丢心跳；心跳间隔由 Manifest `health.heartbeat_interval_sec` 声明（取值 10~300 秒）。
>
> **规则 SC-22**：双活窗口**只对入向凭证**（智能体持有的 Agent Key）有实际意义；出向凭证轮换时旧密文立即作废（平台自己持有，无需兼容期）。
>
> **规则 SC-30**（fail-closed）：双活窗口的输入取不到时（没有活跃版本、Manifest 字段缺失或非法），
> 窗口一律退化为 `0`——旧凭证**立即**失效。绝不给一个"状态不明"的智能体留活路。
>
> **规则 SC-31**：入向轮换**不得**改变凭证寿命——新凭证继承旧凭证的 `expires_at`。
> 否则"轮换一次续命一年"会成为绕过 TTL 的后门。

> **为什么"缩短 `expires_at`"而不是"加一个状态位"**
>
> 双活窗口**不需要新的状态**：`status` 保持 `active` 表示"此刻仍有效"，
> 而"何时失效"由 `expires_at` 说了算。于是：
>
> - 窗口内：新旧都是 `active` 且都未过期 → **均有效**；
> - 窗口后：旧凭证的 `expires_at` 已过 → 判定为 `expired`（**惰性收敛**，读时算，不用后台作业扫表）；
> - 新增状态位反而要改 DDL、加 CHECK、加迁移，还要让"当前有效集合"的判定多一条分支。
>
> 这也是 `expires_at` 被缩短成 `min(原 expires_at, grace_until)` 而不是直接设成 `grace_until` 的原因——
> 旧凭证本来就要过期的话，窗口**不会**把它延后。

### 5.2 轮换检查清单

- [ ] 新 key 已在智能体侧生效（旧 key 仍在双活窗口内）
- [ ] 观察一个完整心跳周期，确认 `last_used_at` 已迁移到新凭证
- [ ] 双活窗口结束后确认旧凭证 `status` 收敛为 `expired`
- [ ] 轮换事件已写审计 `credential.rotate`，`detail` 只含 `key_prefix` / `credential_type` / `direction` / `rotated_from`
- [ ] 新旧凭证**均未**写入日志 / 指标标签 / 调用记录

**出向专属（轮换 / 吊销时逐条核对）**

- [ ] 新凭证的 `ciphertext` 与 `kek_id` 均已落库，`secret_ref` 指向新凭证 ID
- [ ] 旧凭证 `status='revoked'`、`revoked_at` 已写入（**立即作废，不等窗口**）
- [ ] 审计 `credential.rotate` 的 `detail` 含 `key_prefix` / `credential_type` / `direction` / `rotated_from`，**不含** `ciphertext` / `kek_id` / `secret_ref` 全文
- [ ] 托管形态（`secret_ref` 由调用方提供）的凭证**没有**发起过轮换——那会返回 `20003`

---

## 6. ETag 与增量拉取

### 6.1 端点行为

`GET /v1/agents/{agent_id}/config` 返回 6 层合并结果，并支持条件请求：

| 请求头                               | 响应                             | 语义                 |
| ------------------------------------ | -------------------------------- | -------------------- |
| 无 `If-None-Match`                   | `200` + `ETag` 头 + 合并结果     | 全量下发             |
| `If-None-Match: <etag>` 且**未变更** | `304 Not Modified`               | 无响应体，不重复传输 |
| `If-None-Match: <etag>` 且**已变更** | `200` + **新** `ETag` + 合并结果 | 全量下发             |

> **规则 SC-23**：`ETag` 是**合并结果**的指纹，不是单层配置的指纹。任何一层变化都会改变合并结果，因而改变 `ETag`。

### 6.2 ETag 计算

```text
ETag = "W/" + base64url( SHA-256( canonical_json(merged_config) ) )[0:32]
```

| 项         | 规则                                                                    |
| ---------- | ----------------------------------------------------------------------- |
| 指纹对象   | **合并后的完整配置**，不是各层分别算                                    |
| 规范化     | key 按字典序排序、无多余空白、UTF-8 编码（保证同一逻辑配置得同一 ETag） |
| 弱校验前缀 | `W/`（弱 ETag）——配置是语义等价即可，无需字节级一致                     |
| 敏感字段   | `ETag` 的计算**不包含**任何密钥明文；密钥本就不在配置结果中             |

> **规则 SC-24**：`ETag` 的计算输入**必须**是规范化后的 JSON。同一份配置用不同 key 顺序序列化会得到不同哈希，导致客户端反复全量拉取。

### 6.3 推送与轮询

| 机制     | 说明                                                                              |
| -------- | --------------------------------------------------------------------------------- |
| 事件推送 | 配置变更后通过 `config.updated` 事件推送，智能体收到后带 `If-None-Match` 重新拉取 |
| 轮询兜底 | 智能体按心跳节奏轮询 `GET /v1/agents/{agent_id}/config`，携带上次的 `ETag`        |

> **规则 SC-25**：`ETag` 由**服务端**生成并返回，客户端**不得**自行构造。客户端只负责原样回传。
>
> **规则 SC-26**：`If-None-Match` 的值必须与**当前合并结果**比对，而不是与"上次拉取时的结果"比对——服务端只有一份当前状态。

### 6.4 写侧的乐观闸门（`If-Match`）

配置是**共享**的——同一条部署下的所有实例读**同一份**配置。
两个人同时改同一个键时，后写的那次会把前一次的结果**静默覆盖**，
而前一个人以为自己的改动生效了。`If-Match` 把这种情况变成一次**显式**的 409。

| 请求头                          | 响应                             | 语义                                         |
| ------------------------------- | -------------------------------- | -------------------------------------------- |
| 无 `If-Match`                   | `200` + `ETag` + 合并结果        | **无条件覆盖**（last-write-wins）            |
| `If-Match: <etag>` 且**匹配**   | `200` + **新** `ETag` + 合并结果 | 写入成功                                     |
| `If-Match: <etag>` 且**不匹配** | `409`（`10005 CONFLICT`）        | **不写任何东西**（配置 / 审计 / 事件都不落） |

> **规则 SC-36**：写侧**必须**先重新读一次当前合并结果再比对 `If-Match`
> （比对的是**当前**状态，不是客户端上次拉取时的那份——SC-26）。
> 不匹配 → `409` + `details.current_etag` / `details.expected_etag`，
> **不写**任何东西；不带 `If-Match` 就是**无条件覆盖**。
>
> **规则 SC-37**：一次写入 = **三个写、一个事务**——配置项 + 审计 `config.update`
>
> - 发件箱 `config.updated` 在**同一个事务**里落库
>   （[ADR-0010](../adr/0010-event-bus-and-outbox.md) 决策 1）。
>   审计详情**只记键名**（`changed_fields`）、**不记值**——值里可能有 `secret://` 引用；
>   键名**不得**叫 `keys`（脱敏管线按"键名含 `key`"整体删除该键，A-39）。

---

## 7. 可执行检查

### 7.1 断言合并顺序与数组替换

```sql
-- 查看某部署在各层的配置项
SELECT scope_type, scope_id, key, value_json, version
  FROM agent_config_items
 WHERE tenant_id = 'tn_XXXXXXXXXXXXXXXXXXXXXXXXXX'
   AND scope_id = 'dep_XXXXXXXXXXXXXXXXXXXXXXXXXX'
 ORDER BY scope_type, key;
```

### 7.2 断言配置项中无密钥材料

```sql
-- 期望：0 行
SELECT id, scope_type, key
  FROM agent_config_items
 WHERE tenant_id = 'tn_XXXXXXXXXXXXXXXXXXXXXXXXXX'
   AND (key ILIKE '%password%'
     OR key ILIKE '%secret%'
     OR key ILIKE '%token%'
     OR key ILIKE '%api_key%'
     OR value_json::text ~ 'ak_[a-z_]+_[A-Za-z0-9]{16,}');
```

### 7.3 断言 ETag 稳定

```bash
# 连续两次拉取，ETag 必须相同
for i in 1 2; do
  curl -si "https://api.agentvisor.dev/v1/agents/$AGT/config" \
    -H "X-Agent-Key: $AGENT_KEY" | grep -i '^ETag:'
done
```

### 7.4 断言条件请求返回 304

```bash
ETAG=$(curl -si "https://api.agentvisor.dev/v1/agents/$AGT/config" \
        -H "X-Agent-Key: $AGENT_KEY" | grep -i '^ETag:' | tr -d '\r' | cut -d' ' -f2)
curl -s -o /dev/null -w '%{http_code}\n' \
  "https://api.agentvisor.dev/v1/agents/$AGT/config" \
  -H "X-Agent-Key: $AGENT_KEY" -H "If-None-Match: $ETAG"
# 期望：304
```

### 7.5 断言信封加密分离

```sql
-- 出向凭证：ciphertext 与 kek_id 必须是两列且均非空
SELECT id, type, key_prefix, kek_id,
       (ciphertext IS NOT NULL) AS has_ciphertext,
       (secret_ref IS NOT NULL) AS has_secret_ref
  FROM agent_credentials_outbound
 WHERE tenant_id = 'tn_XXXXXXXXXXXXXXXXXXXXXXXXXX'
   AND status = 'active';
```

---

## 8. 自检清单

- [ ] 合并顺序为 `platform → tenant → project → environment → deployment → instance`（SC-01）
- [ ] 数组**整体替换**，不按索引合并（SC-04）
- [ ] 高层 `null` 删除键（SC-05）
- [ ] 全部 6 层都参与合并，空层不跳过（SC-08）
- [ ] `PUT /v1/agents/{agent_id}/config` 只写 `scope_type='deployment'`（SC-02）
- [ ] `secret_ref` 只出现在引用处，无密钥明文（SC-10）
- [ ] 解析 `secret_ref` 时校验租户归属（SC-12）
- [ ] 入向只存哈希，出向只存密文 + `kek_id`（SC-17）
- [ ] KMS 不可用返回 `50007`，不降级硬解（SC-15）
- [ ] 双活窗口 = 倍数 × 心跳间隔，倍数可配置（SC-20 / SC-21）
- [ ] `ETag` 基于规范化后的合并结果；未变更返回 304（SC-23 / SC-24）
- [ ] 配置视图锚定在部署上；可见部署 ≥ 2 条时要求显式 `deployment_id`（SC-32）
- [ ] `scope` 只有 `agent` / `deployment` 两个取值；`version` 是各行版本之和（SC-33）
- [ ] 写入只动**提交上来的键**，删除靠显式 `null`（SC-35）
- [ ] `If-Match` 不匹配 → 409，且**零写入**（SC-36）
- [ ] 配置 + 审计 + 事件**同事务**；审计详情只有键名没有值（SC-37）
- [ ] 配置项、审计详情、日志中无密钥材料（SC-11 / CF-03）
