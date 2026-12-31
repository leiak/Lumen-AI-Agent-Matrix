# 密钥管理

> AgentVisor 的密钥存储、轮换、吊销与分级规范：谁存、怎么加密、多久换一次、泄漏了怎么断。

**真源状态**：本文档是**密钥存储模型、轮换与吊销流程、秘密分级**的唯一真源。环境变量名以 [配置与环境变量清单](../operations/config-env.md) 为准；密钥的落库结构以 [数据库 DDL](../data/database-ddl.sql) 为准；凭证方向拆分以 [冲突裁决台账](../conflict-ledger.md) C-13 / C-14 / C-15 / C-19 为准。

## 相关

- [配置与环境变量清单](../operations/config-env.md) —— 环境变量名、敏感变量清单的唯一真源
- [数据库 DDL](../data/database-ddl.sql) —— `agent_credentials_inbound` / `agent_credentials_outbound` 的列定义
- [工程规范](./engineering-standards.md) —— ES-60 ~ ES-65 的密钥相关禁止事项
- [冲突裁决台账](../conflict-ledger.md) —— C-13 / C-14 / C-15 / C-19 的凭证裁决
- [术语表与命名约定](../glossary.md) —— `secret_ref` 格式、ID 前缀、`secret://` 作用域
- [错误码真源](../contracts/error-codes.yaml) —— `40008` / `20003` / `20004` / `50007`
- [验收标准](./testing/acceptance-criteria.md) —— M5-8 / M5-9 的验收条目与用例编号

---

## 1. KMS / Vault 选型

### 1.1 选型对比

| 维度     | 云托管 KMS                  | HashiCorp Vault                                               | 结论                                                                                        |
| -------- | --------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 密钥存储 | 托管 HSM，密钥不出厂商边界  | 密钥可自持（HSM / 软存储 / 云 KMS 后端）                      | 平台**不自建 HSM**；staging/prod 走 Vault，便于与 `KMS_PROVIDER` 单点切换                   |
| 静态加密 | 原生支持信封加密与 KMS 信封 | Transit 引擎原生支持 envelope encryption（`transit/encrypt`） | 两者均可；Vault 的 Transit 引擎同时提供**版本化 KEK** 与**重包裹**，是 KEK 轮换零中断的前提 |
| 动态凭据 | 多数厂商支持短期凭据签发    | 支持动态数据库凭据、SSH 证书、PKI 签发                        | 本项目**不需要**动态凭据：出向凭证由智能体侧持有并静态配置                                  |
| 轮换     | 托管自动轮换，接口统一      | `transit/keys/<name>/rotate` 手动 / 外部调度触发              | Vault 可**手动 + 可编排**，便于演练"轮换零中断"                                             |
| 审计     | 云厂商审计日志              | Vault 自身审计日志（`sys/audit`）+ 平台侧 `audit_events`      | 需**平台侧留痕**（M4-5 审计覆盖率 100%），Vault 审计只作补充                                |
| 可用性   | SLA 通常高于 99.99%         | 单集群需自建 HA；故障模式见下                                 | Vault 不可用时平台**不降级**，直接返回 `50007`                                              |
| 运维成本 | 低（免运维）                | 中（需自建集群、备份、升级）                                  | 本项目规模下，Vault 的**轮换与重包裹能力**收益大于运维成本                                  |
| 故障模式 | 厂商区域故障 / 配额耗尽     | Vault 集群不可用 / seal-unseal 未执行 / Transit 引擎超时      | 两者都映射到 `50007 SECRET_UNAVAILABLE`；**禁止**用旧缓存硬解                               |

### 1.2 本项目的选择

| 环境               | `KMS_PROVIDER` | 密钥后端                                              | 说明                                                                                         |
| ------------------ | -------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `local` / `dev`    | `local`        | 本地主密钥文件 `KMS_LOCAL_MASTER_KEY_FILE`            | 仅用于本地开发与 CI，降低门槛                                                                |
| `staging` / `prod` | `vault`        | Vault + **AppRole** 认证 + **Transit 引擎**做信封加密 | `KMS_VAULT_AUTH_METHOD=approle`，KEK 名称取 `KMS_VAULT_TRANSIT_KEY`（默认 `agentvisor-kek`） |

> **规则 SM-01**：`KMS_PROVIDER=local` **仅限** `PLATFORM_ENV` 为 `local` / `dev`。staging / prod 使用 `local` 时进程启动失败（配置校验层拒绝）。
>
> **规则 SM-02**：密钥服务不可用时，出向凭证解密失败 → `50007 SECRET_UNAVAILABLE`；**不得**降级为"用旧缓存硬解"。staging / prod 的敏感变量只能来自密钥服务（`config-env.md` 规则 CF-01），**禁止**用 `.env` 覆盖。

---

## 2. KEK / DEK 分层（信封加密）

### 2.1 为什么要拆两层

**KEK（主密钥）** 存在 KMS / Vault 内，**永不离开 KMS 边界**；**DEK（数据密钥）** 用于加密密钥体本身。分层的直接收益：**KEK 轮换不需要重新加密业务数据**，只需对 DEK 做一次"重包裹"（re-wrap），数据密文保持不变。

### 2.2 加密链路

```mermaid
flowchart TB
  S["出向凭证明文<br/>（由 secret_ref 解析得到）"] --> E["Vault Transit 加密<br/>POST /v1/transit/encrypt/agentvisor-kek"]
  E --> C["ciphertext<br/>（DEK 加密后的密钥体）"]
  E --> W["wrapped DEK<br/>（由 KEK 包裹，随 ciphertext 一同由 KMS 返回）"]
  C --> DB[("agent_credentials_outbound.ciphertext")]
  W --> DB
  K["kek_id = agentvisor-kek / v&lt;版本号&gt;"] --> DB2[("agent_credentials_outbound.kek_id")]
```

| 落库列                                  | 内容                                     | 说明                                                        |
| --------------------------------------- | ---------------------------------------- | ----------------------------------------------------------- |
| `agent_credentials_outbound.ciphertext` | 密钥体的密文（`BYTEA`）                  | 解密后得到出向密钥明文                                      |
| `agent_credentials_outbound.kek_id`     | KEK 标识与版本（如 `agentvisor-kek/v3`） | 指向 KEK 的**具体版本**，支持多版本共存                     |
| `agent_credentials_outbound.secret_ref` | 指向密钥服务的引用                       | 与 `ciphertext` / `kek_id` 分离：前者是引用，后者是托管副本 |
| `agent_credentials_outbound.key_prefix` | 展示用前缀（如 `ak_live_ab12`）          | 列表接口**只**返回它，不返回密文或明文                      |

### 2.3 加解密命令（可直接复制）

```bash
# 加密：生成 DEK 并用 KEK 包裹，输出 ciphertext（base64）
vault write transit/encrypt/agentvisor-kek plaintext=$(printf '%s' 'AKIA_EXAMPLE_SECRET' | base64 -w0)

# 解密：按 kek_id 指向的版本解密
vault write transit/decrypt/agentvisor-kek key_version=3 ciphertext='vault:v1:XXXX'

# 重包裹：用 KEK 的最新版本重新包裹 DEK，密文随之改变
vault write transit/rewrap/agentvisor-kek ciphertext='vault:v1:XXXX'
```

> **规则 SM-04**：`kek_id` 必须记录**版本号**。只记 KEK 名字会导致"轮换即中断"——旧数据用新版本解不开，新数据用旧版本也解不开。

---

## 3. 轮换流程与周期

### 3.1 周期

| 对象            | 周期  | 环境变量                | 默认值 |
| --------------- | ----- | ----------------------- | ------ |
| KEK（主密钥）   | 90 天 | `KMS_KEY_ROTATION_DAYS` | `90`   |
| DEK（数据密钥） | 30 天 | `KMS_DEK_ROTATION_DAYS` | `30`   |

### 3.2 KEK 轮换步骤（多版本共存，零中断）

```bash
# 步骤 1：轮换 KEK，产生新版本（Vault Transit 真实 API：POST /v1/transit/keys/agentvisor-kek/rotate）
vault write transit/keys/agentvisor-kek/rotate

# 步骤 2：读取当前最新版本号与历史版本列表
vault read -format=json transit/keys/agentvisor-kek

# 步骤 3：对每条出向凭证执行重包裹（输入 ciphertext，输出用新 KEK 版本加密的 ciphertext）
vault write transit/rewrap/agentvisor-kek ciphertext='vault:v1:XXXX'

# 步骤 4：更新该行的 ciphertext 与 kek_id（kek_id 写入新版本号）
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "
UPDATE agent_credentials_outbound
   SET ciphertext = '\x<新密文的十六进制>',
       kek_id     = 'agentvisor-kek/v<新版本号>'
 WHERE tenant_id = 'tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8'
   AND status = 'active';"

# 步骤 5：抽样验证解密（必须能解开）
vault write transit/decrypt/agentvisor-kek key_version=<新版本号> ciphertext='vault:v1:XXXX'

# 步骤 6：确认无残留旧版本引用后，裁剪旧版本（POST /v1/transit/keys/agentvisor-kek/trim）
vault write transit/keys/agentvisor-kek/trim min_decryption_version=1
```

### 3.3 对在线调用的影响

- **不得中断正在进行的解密**：轮换期间旧 KEK 版本仍然存在，解密按 `kek_id` 指向的**版本**执行，而非"始终用最新版本"。
- 多版本共存的实现：KEK 轮换后 Vault 保留全部历史版本；`kek_id` 逐行推进到新版本；**重包裹完成并验证后**才裁剪旧版本。
- 步骤 3 ~ 5 之间，旧版本仍可用，因此正在进行的调用不会失败。
- 步骤 6（裁剪）**必须**在全部行 `kek_id` 已推进、且抽样解密全部成功后执行；裁剪后旧密文**永久不可解**。

> **规则 SM-05**：KEK 轮换的完成判据是"**全部** `status='active'` 的出向凭证 `kek_id` 指向新版本，且抽样解密成功"，而不是"rotate 命令返回成功"。

### 3.4 DEK 轮换步骤

```bash
# 步骤 1：为 DEK 生成新的密文（Vault 会产生新的 wrapped DEK）
vault write transit/encrypt/agentvisor-kek plaintext=$(printf '%s' '<出向密钥明文>' | base64 -w0)

# 步骤 2：更新库中该行的 ciphertext（kek_id 不变，KEK 未轮换）
# 步骤 3：更新 agent_credentials_outbound.key_prefix（若前缀随轮换变化）
# 步骤 4：抽样验证 vault write transit/decrypt/agentvisor-kek ciphertext='vault:v1:XXXX'
```

> **规则 SM-06**：DEK 轮换**必须**走 `rotateCredential` 接口（见 §5），以便同时产生新 `key_prefix` 与 `rotated_from` 血缘；直接改库的 DEK 轮换不被允许。出向凭证无双活窗口（SC-22），所以这里的收益是**血缘可追溯**与**密文重新封装**，**不是**兼容性。

---

## 4. 证书签发（mTLS）

### 4.1 Manifest 侧声明

`auth.type = mtls` 时，`agent-manifest.schema.json` 的 `auth.oneOf` 分支要求 **`secret_ref` 必填**（客户端证书与私钥的引用）；`ca_ref` 可选，用于校验智能体侧证书链。

| 字段              | 含义                                  | 格式                                                                                         |
| ----------------- | ------------------------------------- | -------------------------------------------------------------------------------------------- |
| `auth.type`       | `mtls`                                | 枚举固定值                                                                                   |
| `auth.secret_ref` | 客户端证书 + 私钥的引用               | `secret://<scope>/<id>/<name>`，`scope ∈ platform\|tenant\|project\|environment\|deployment` |
| `auth.ca_ref`     | CA 证书引用（用于校验智能体侧证书链） | `^secret://[A-Za-z0-9_.:-]+/[A-Za-z0-9_.:-]+/[A-Za-z0-9_.:-]+$`                              |

示例（`secret_ref` 指向项目作用域下的客户端证书）：

```json
{
  "auth": {
    "type": "mtls",
    "secret_ref": "secret://project/prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8/reviewer_client_cert",
    "ca_ref": "secret://project/prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8/reviewer_ca"
  }
}
```

### 4.2 签发链路

```text
智能体注册（POST /v1/projects/{project_id}/agents/register）并提交 CSR
   → 平台创建出向凭证（agent_credentials_outbound.type='mtls'）
   → CA 签发客户端证书 → 证书 + 私钥写入 secret_ref 指向的密钥服务位置
   → 平台按需解封并建立 mTLS 连接；到期时刻记入 agent_credentials_outbound.expires_at
```

平台**不落**明文证书私钥；`auth.ca_ref` 用于校验智能体侧证书链。

### 4.3 有效期与续期

| 项                   | 口径                                                                 | 依据                                                                    |
| -------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 客户端证书有效期     | 90 天                                                                | 与 `config-env.md` §16 敏感变量的 90 天轮换周期对齐                     |
| 续期提前量           | 30 天                                                                | 与 `KMS_DEK_ROTATION_DAYS` 默认 30 天对齐：到期前 30 天即开始签发新证书 |
| 平台侧记录的到期时刻 | `agent_credentials_outbound.expires_at`                              | DDL 已有列                                                              |
| 证书过期的错误码     | `20004 CREDENTIAL_EXPIRED`（HTTP 410），`details.direction=outbound` | 错误码真源                                                              |
| 证书被智能体拒绝     | `20003 CREDENTIAL_INVALID`（HTTP 401），`details.direction=outbound` | 错误码真源                                                              |

### 4.4 客户端证书轮换（**无双活窗口**）

mTLS 客户端证书是**出向**凭证（`agent_credentials_outbound.type='mtls'`，见 §4.2），
因此它**不适用** §6 的双活窗口：轮换走 `rotateCredential` 端点，旧证书**立即失效**（SC-22）。

1. 平台签发新客户端证书，通过 `rotated_from` 记录血缘。
2. 轮换在**一个事务**内完成：旧证书 `status='revoked'` + 新证书落库。
3. 旧证书**立即**不能用于建立 mTLS 连接；被智能体拒绝时返回 `20003 CREDENTIAL_INVALID`，
   `details.direction='outbound'`。

> **需要"新旧证书并存"怎么办**：由 **CA 侧**签发带重叠有效期的新证书链（例如旧证书在
> 新证书生效后仍保留 24 小时），而不是让平台凭证层提供窗口——凭证层只有**一个**
> `rotateCredential` 语义，加窗口就得新增状态位与 DDL 迁移。
>
> **规则 SM-07**：mTLS 是**出向**凭证，**不适用**双活窗口（SC-22）——与 §6 的口径一致，
> 既不共用窗口，也**不得为 mTLS 另设窗口**。入向只有 `api_key`（AS-27），
> 因此 §6 的双活窗口与 mTLS 在实现上**永不同时**作用于一条凭证。

## 5. 应急吊销流程

### 5.1 唯一入口

吊销入口是：

```http
DELETE /v1/projects/{project_id}/agents/{agent_id}/credentials/{cred_id}
```

| 项          | 值                                                     |
| ----------- | ------------------------------------------------------ |
| operationId | `revokeCredential`                                     |
| 语义        | 立即失效。泄漏应急吊销用此接口                         |
| 成功响应    | HTTP 200 + 统一包络（`code=0`）                        |
| 权限        | 需要该项目的凭证管理权限；无权限返回 `40001` / `40004` |
| 不存在      | HTTP 404                                               |
| 幂等        | 重复吊销同一 `cred_id` 仍返回 200，状态保持 `revoked`  |

### 5.2 入向与出向的吊销差异

| 维度             | 入向（`agent_credentials_inbound`）                                 | 出向（`agent_credentials_outbound`）                                   |
| ---------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 持有方           | 智能体持有，平台只存 `key_hash` + `key_prefix`                      | 平台持有，用于调用智能体                                               |
| 吊销动作         | `status='revoked'` + `revoked_at=now()`                             | `status='revoked'` + `revoked_at=now()`                                |
| 生效面           | 该 `X-Agent-Key` 的所有请求（注册 / 心跳 / 状态 / 配置 / 事件上报） | 平台调用该智能体的所有出向请求                                         |
| 旧密钥请求的返回 | `40008 AGENT_KEY_INVALID`（HTTP 401），`details.reason='revoked'`   | `20003 CREDENTIAL_INVALID`（HTTP 401），`details.direction='outbound'` |
| 附带影响         | `agent_credentials_inbound.last_used_at` 停止推进                   | `ciphertext` 保留但不再被解封；后续需重建凭证                          |

> **规则 SM-08**：吊销是**立即生效**的，不经过双活窗口；双活窗口只适用于**轮换**。
>
> **规则 SM-09**：吊销后平台**不得**再解封该出向凭证的密文；已缓存的解密结果（`KMS_KEY_CACHE_TTL_SEC`）必须随吊销即时失效。

### 5.3 应急吊销 SOP

| 步骤 | 动作         | 命令 / 操作                                                                | 判据                                                                   |
| ---- | ------------ | -------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 1    | 确认泄漏范围 | 确认 `cred_id` 属于哪个 `agent_id` / 方向                                  | 命中 `agent_credentials_*` 表                                          |
| 2    | 立即吊销     | 见下方 curl                                                                | HTTP 200                                                               |
| 3    | 验证入向     | `psql` 查询状态                                                            | `status='revoked'` 且 `revoked_at` 非空                                |
| 4    | 验证出向     | 同上，查 `agent_credentials_outbound`                                      | `status='revoked'`                                                     |
| 5    | 验证拒绝行为 | 用旧 key 调心跳接口                                                        | 返回 HTTP 401 + `code=40008` + `details.reason='revoked'`              |
| 6    | 通知         | 通知智能体负责人与平台值班                                                 | 记录于 `audit_events`（`action` 含吊销动作，`actor_id` 为 OIDC `sub`） |
| 7    | 事后         | 签发新凭证并通知接入方更新；如涉及 `AUTH_AGENT_KEY_PEPPER`，按 §8 全量重发 | 见 §5.2 差异表                                                         |

```bash
# 步骤 2：立即吊销
curl -sS -X DELETE \
  "http://localhost:8080/v1/projects/prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8/agents/agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8/credentials/cred_01HZY7K9Q2M4N6P8R0T2V4X6Y8" \
  -H "Authorization: Bearer $ACCESS_TOKEN"

# 步骤 3 / 4：验证状态（入向 + 出向）
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "
SELECT id, direction, status, revoked_at FROM (
  SELECT id, 'inbound' AS direction, status, revoked_at FROM agent_credentials_inbound
  UNION ALL
  SELECT id, 'outbound' AS direction, status, revoked_at FROM agent_credentials_outbound
) c WHERE id = 'cred_01HZY7K9Q2M4N6P8R0T2V4X6Y8';"

# 步骤 5：验证旧 key 已被拒绝（期望 401）
curl -sS -o /dev/null -w '%{http_code}\n' \
  -X POST "http://localhost:8080/v1/agents/agt_01HZY7K9Q2M4N6P8R0T2V4X6Y8/heartbeat" \
  -H "X-Agent-Key: ak_old_leaked_key" \
  -H "Content-Type: application/json" \
  -d '{"instance_id":"inst_01HZY7K9Q2M4N6P8R0T2V4X6Y8","status":"healthy","timestamp":"2026-12-12T00:00:00Z"}'
```

> **规则 SM-10**：应急吊销的生效时间必须 ≤ **5 分钟**（M5-9），从 `revokeCredential` 调用到旧密钥完全不可用计时。
>
> **规则 SM-11**：吊销属于写操作，必须 100% 写入 `audit_events`（M4-5）。

> **SM-10 的自动化验收**：吊销演练已被固化为实栈自检
> `apps/api/test/live/rollout.live-check.ts`（**TC-ROLLOUT-LIVE-7 ~ TC-ROLLOUT-LIVE-9**，
> 门禁 **L-21**）：真实 argon2id 校验 + 真实 HTTP 表面，断言吊销后旧 key 返回
> `40008 AGENT_KEY_INVALID`（HTTP 401 + `reason=revoked`）、吊销终态可查、重复吊销幂等。
> **2026-12-31 实测生效耗时 1463 ms**（目标 ≤ 300 s）。
> 计时口径与演练步骤见 [应急响应手册 §9.2](./runbooks/incident-response.md)。

## 6. 入向凭证轮换的双活窗口 = 2 × `heartbeat_interval_sec`

> **窗口只对入向凭证存在。** 出向凭证由**平台**持有密钥，平台不需要兼容"还在用旧版的智能体"——
> 旧密文**立即作废**反而更安全（SC-22）。详见 [`secrets-config.md` §5.1](../security/secrets-config.md)。

### 6.1 公式

```text
grace_window_sec = AUTH_CREDENTIAL_GRACE_MULTIPLIER × heartbeat_interval_sec
```

| 参数                               | 来源                                                                         | 默认值       |
| ---------------------------------- | ---------------------------------------------------------------------------- | ------------ |
| `AUTH_CREDENTIAL_GRACE_MULTIPLIER` | [`config-env.md` §9](../operations/config-env.md)                            | `2`          |
| `heartbeat_interval_sec`           | **当前活跃版本**的 Manifest `health.heartbeat_interval_sec`（取值 10 ~ 300） | 由智能体声明 |

示例：`heartbeat_interval_sec = 30` → 双活窗口 = `2 × 30 = 60` 秒。

**输入取不到时（fail-closed）**：

| 情形                                   | 窗口 | 后果                                     |
| -------------------------------------- | ---- | ---------------------------------------- |
| 智能体**没有活跃版本**                 | `0`  | 旧凭证**立即**失效                       |
| Manifest 里该字段缺失 / 为 `NULL`      | `0`  | 旧凭证**立即**失效                       |
| 该字段不是合法整数 / 非正整数          | `0`  | 旧凭证**立即**失效                       |
| `AUTH_CREDENTIAL_GRACE_MULTIPLIER` < 1 | —    | **进程启动失败**（配置错误必须显式失败） |
| `heartbeat_interval_sec` 非正数        | —    | **抛错**，轮换失败（不静默退化）         |

> 前三行是"**状态不明**"→ 一律按**最严**处理；后两行是"**配置写错了**"→ 让它**响亮地失败**。
> 两者必须分开：把配置错误也悄悄退化成 0，等于让所有凭证的窗口莫名消失且无人察觉。

### 6.2 依据

- `rotateCredential` 的接口描述（OpenAPI）：入向 → "旧凭证**保留双活窗口**（默认 2 × `heartbeat_interval_sec`），双活期内新旧均有效"；出向 → "**无双活窗口**，旧密文**立即作废**"，响应**恒不返回** `grace_until`。
- 接口返回体含 `grace_until`（`format: date-time`），即双活窗口的截止时刻；`grace_until = 轮换时刻 + grace_window_sec`。**仅入向存在**。
- [`config-env.md` §9](../operations/config-env.md) 对 `AUTH_CREDENTIAL_GRACE_MULTIPLIER` 的定义："凭证轮换双活窗口倍数；窗口 = 倍数 × `heartbeat_interval_sec`"。
- M5-8 硬指标："密钥轮换零中断：轮换窗口 = 2 × `heartbeat_interval_sec`，窗口内新旧凭证**双活**"，用例 `TC-SEC-ROTATE-1`（**入向**语义）。
- 窗口长度的推导与 fail-closed 口径见 [`secrets-config.md` §5.1](../security/secrets-config.md)（SC-20 / SC-30）。

### 6.3 窗口内 / 窗口结束后的行为（**入向**）

| 阶段   | 项           | 行为                                                                                       |
| ------ | ------------ | ------------------------------------------------------------------------------------------ |
| 窗口内 | 新凭证       | 立即可用（`status='active'`）；`rotated_from` 指向旧凭证 id                                |
| 窗口内 | 旧凭证       | **仍然可用**（`status='active'`），直到 `grace_until`                                      |
| 窗口内 | 智能体调平台 | 新旧 `X-Agent-Key` 均可通过认证                                                            |
| 窗口内 | 落库方式     | **只缩短旧凭证的 `expires_at`**（到 `min(原 expires_at, grace_until)`），**不改 `status`** |
| 窗口后 | 旧凭证       | 按 `expires_at` **惰性收敛**为 `expired`（**不写** `revoked_at`，**不是** `revoked`）      |
| 窗口后 | 旧 key 请求  | `40008 AGENT_KEY_INVALID`（HTTP 401），`details.reason='expired'`                          |
| 窗口后 | 记录         | `agent_credentials_inbound.last_used_at` 停止推进                                          |

> **落库不引入新状态**：`status` 保持 `active` 表示"此刻仍有效"，"何时失效"由 `expires_at` 说了算。
> 于是**不需要**新增状态位、**不需要**改 DDL，窗口过后靠 `expires_at` 自然收敛（[`secrets-config.md` §5.1](../security/secrets-config.md)）。

### 6.4 出向轮换（**无窗口**）

| 阶段   | 项            | 行为                                                                            |
| ------ | ------------- | ------------------------------------------------------------------------------- |
| 轮换后 | 新凭证        | 立即可用（`status='active'`），`ciphertext` + `kek_id` 落库                     |
| 轮换后 | 旧凭证        | **立即** `status='revoked'`（单事务内作废 + 落库）                              |
| 轮换后 | `grace_until` | 响应**恒不返回**该字段                                                          |
| 轮换后 | 旧密文        | 调用返回 `20003 CREDENTIAL_INVALID`（HTTP 401），`details.direction='outbound'` |

> **规则 SM-12**：轮换**不得**与吊销混用。轮换 = 双活窗口内新旧并行；吊销 = 立即单边失效。
>
> **规则 SM-18**：双活窗口**只对入向凭证**有实际意义。出向轮换的旧密文**立即作废**，
> 响应里**不得**出现 `grace_until`。任何"出向也有宽限期"的实现都是把"平台自己持密钥"
> 当成了"智能体持密钥"——直接删掉。
>
> **规则 SM-19**：双活窗口**不引入新状态**。旧凭证只被**缩短 `expires_at`**，
> `status` 不动；窗口过后按 `expires_at` **惰性收敛**为 `expired`（**不是** `revoked`，
> 也不写 `revoked_at`）。这样不需要改 DDL，也就不需要为"窗口期"单独做数据迁移。
>
> **规则 SM-20**：入向轮换**不得**改变凭证寿命——新凭证**继承**旧凭证的 `expires_at`。
> 否则"轮换一次续命一年"会成为绕过 TTL 的后门。

---

## 7. 秘密分级

### 7.1 分级定义

- **S0 公开**：可对外公开（如指标名、协议字段名）。
- **S1 内部**：仅限内部系统读取，泄漏不构成直接越权。
- **S2 机密**：泄漏可导致数据被读取或伪造。
- **S3 绝密**：泄漏可导致越权调用、密钥解密或全量数据暴露。

### 7.2 分级清单

| 等级 | 变量 / 对象                                                                                     | 存放位置（Vault 路径）                                                                                                                        | 可否进代码库 | 可否进日志 | 轮换周期     | 责任人                       |
| ---- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ---------- | ------------ | ---------------------------- |
| S0   | `PLATFORM_ENV`、`KMS_VAULT_TRANSIT_KEY`、`AUTH_AGENT_KEY_PREFIX`                                | 不入密钥服务（部署清单明文）                                                                                                                  | 可           | 可         | 不适用       | 开发者                       |
| S1   | `DATABASE_HOST`、`DATABASE_NAME`、`S3_BUCKET`、`LOKI_URL`                                       | 不入密钥服务                                                                                                                                  | 可           | 可         | 不适用       | 开发者                       |
| S2   | `TEMPORAL_API_KEY`、`S3_SECRET_ACCESS_KEY`、`OTEL_EXPORTER_OTLP_HEADERS`、`KMS_VAULT_SECRET_ID` | `secret://platform/temporal/api-key`、`secret://platform/s3/results`、`secret://platform/otel/auth-header`、`secret://platform/vault/approle` | **否**       | **否**     | 90 天        | 平台负责人                   |
| S2   | `DATABASE_PASSWORD`、`REDIS_PASSWORD`                                                           | `secret://platform/database/agentvisor#password`、`secret://platform/redis/agentvisor#password`                                               | **否**       | **否**     | 90 天        | 平台负责人                   |
| S2   | `AUTH_INTERNAL_TOKEN`                                                                           | `secret://platform/internal/service-token`                                                                                                    | **否**       | **否**     | 90 天        | 平台负责人                   |
| S3   | `AUTH_AGENT_KEY_PEPPER`                                                                         | `secret://platform/agent-key/pepper`                                                                                                          | **否**       | **否**     | 180 天       | 安全负责人（平台负责人会签） |
| S3   | 出向凭证明文（`agent_credentials_outbound.ciphertext`）                                         | 平台：信封加密落库；原件：`secret_ref` 指向的密钥服务位置                                                                                     | **否**       | **否**     | 30 天（DEK） | 项目管理员 `project_admin`   |

> **规则 SM-13**：S2 / S3 的变量在 staging / prod **只能**来自密钥服务（`config-env.md` 规则 CF-01）；本地开发可用 `.env` 覆盖。
>
> **规则 SM-14**：`AUTH_AGENT_KEY_PEPPER` 轮换周期为 **180 天**，长于其他敏感变量——因为轮换 pepper 意味着**全部已发 Agent Key 失效**，需全量重发。

### 7.3 Vault 读取命令（可直接复制）

`secret://<scope>/<id>/<name>#<field>` 对应 Vault KV v2 路径 `secret/<scope>/<id>/<name>`，字段用 `-field` 取：

```bash
vault kv get secret/platform/database/agentvisor -field=password
vault kv get secret/platform/redis/agentvisor -field=password
vault kv get secret/platform/internal/service-token
vault kv get secret/platform/agent-key/pepper
vault kv get secret/platform/vault/approle -field=secret_id
vault kv get secret/platform/s3/results -field=secret_access_key
vault kv get secret/platform/otel/auth-header
vault kv get secret/platform/temporal/api-key
```

## 8. Agent Key 存储

| 项       | 口径                                                                                   |
| -------- | -------------------------------------------------------------------------------------- |
| 存储位置 | `agent_credentials_inbound.key_hash`（校验）+ `key_lookup`（反查）                     |
| 哈希算法 | **argon2id**（单向、不可逆）+ **HMAC-SHA256**（确定性反查键）                          |
| pepper   | `AUTH_AGENT_KEY_PEPPER`，来源为密钥服务 `secret://platform/agent-key/pepper`           |
| 明文     | **永不落库**；仅在创建 / 轮换响应中返回一次                                            |
| 前缀     | `AUTH_AGENT_KEY_PREFIX`，默认 `ak_`；`key_prefix` 形如 `ak_live_ab12`（DDL 注释示例）  |
| 作用域   | `scope ∈ {agent, tenant}`；`tenant` 即 bootstrap key                                   |
| 状态     | `status ∈ {active, revoked, expired}`                                                  |
| 失效判定 | `40008 AGENT_KEY_INVALID`，`details.reason ∈ {not_found, revoked, expired, malformed}` |

```text
key_hash   = argon2id(password = pepper ‖ 明文 key, salt = 随机盐)
key_lookup = HMAC-SHA256(key = pepper, message = 明文 key)
```

> **pepper 的混合方式（实现口径）**：`node-argon2` **没有**原生的 pepper 参数，因此 pepper 以「拼进密码材料」的方式生效——argon2id 的输入是 `pepper ‖ 明文 key`（pepper 直接拼在明文**前面**）。HMAC 路径则用 pepper 作**密钥**。两条路径**共用同一把 pepper**，所以 pepper 一变，历史凭证全部失效。
>
> **规则 SM-15**：pepper **不参与存储**，只在计算哈希时混入（argon2id 拼进密码材料、HMAC 作密钥）。丢失 pepper 等价于全部 Agent Key 永久失效，只能全量重发。
>
> **规则 SM-16**：**两列各司其职**（C-71 裁决）——`key_lookup` 是以 pepper 为密钥的**确定性** HMAC，用于按等值条件**反查**候选行（索引 `idx_cred_inbound_lookup`）；`key_hash` 是 argon2id，**盐随机**，同一明文每次哈希都不同，因此**不可**用于等值查找，只用于**校验**。校验流程恒为「先按 `key_lookup` 定位候选行 → 再用 argon2id 校验 `key_hash`」，且校验用**恒定时间比较**。
>
> **规则 SM-17**：Agent Key 与路径中的 `agent_id` 不一致时，以 **key 反查结果**为准，不一致返回 `40009 AGENT_KEY_MISMATCH`。

## 9. 禁止事项清单

| 编号   | 禁止                                                                                                   | 原因 / 依据                                                                |
| ------ | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| SM-90  | 禁止把密钥、口令、token 写入代码库                                                                     | ES-60；`.env` 必须被 `.gitignore` 排除                                     |
| SM-91  | 禁止把密钥写入镜像层（Dockerfile `ENV` / `ARG` / `COPY`）                                              | ES-60；镜像层可被 `docker history` 读出                                    |
| SM-92  | 禁止在 CI 日志中打印密钥                                                                               | ES-60；`LOG_REDACT_FIELDS` 同样覆盖 CI 输出                                |
| SM-93  | 禁止在错误包络 `details` 中输出密钥明文                                                                | ES-61；`details` 字段集由对应错误码的 `details` 定义约束                   |
| SM-94  | 禁止在审计事件 `detail` 中输出密钥明文                                                                 | ES-61；审计事件是长期留痕，泄漏面更大                                      |
| SM-95  | 禁止在平台配置表（`platform_settings` / `projects.settings` / `agent_config_items`）中以明文列存放密钥 | 业务可配值与密钥是两个层（`config-env.md` 规则 CF-13）；配置表不做信封加密 |
| SM-96  | 禁止在 `listCredentials` 响应中返回凭证明文或哈希                                                      | ES-64；只允许返回 `key_prefix`                                             |
| SM-97  | 禁止把明文出向密钥写入日志 / 错误消息 / 调用记录 `meta`                                                | ES-61；只允许记录 `key_prefix` 或 `secret_ref`                             |
| SM-98  | 禁止使用超级用户或带 `BYPASSRLS` 的数据库角色                                                          | ES-63；超级用户始终绕过 RLS（C-10）                                        |
| SM-99  | 禁止在 `agent_credentials_outbound.ciphertext` 之外另存一份出向密钥明文                                | C-15；平台只允许持有可解封的密文 + `kek_id`                                |
| SM-100 | 禁止在密钥服务不可用时降级为放行或用旧缓存硬解                                                         | SM-02；应返回 `50007 SECRET_UNAVAILABLE`                                   |

> **规则 SM-101**：日志脱敏由 `LOG_REDACT_FIELDS` 承载（默认 `password,secret,token,authorization,x-agent-key,cookie`）；新增敏感字段名必须同步追加该变量并同步 `config-env.md`。
