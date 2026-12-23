# ADR-0006：认证方案——OIDC JWT + Agent Key + bootstrap key + 内部令牌

- **状态**：Accepted
- **日期**：2026-12-12
- **决策者**：AgentVisor 架构组
- **相关**：[ADR-0007 双接入模式](./0007-dual-contract-mode-native-and-adapted.md)、[ADR-0008 错误码与 HTTP 映射](./0008-error-code-to-http-mapping.md)、[ADR-0009 多租户隔离](./0009-multi-tenant-rls-isolation.md)、[ADR-0014 平台不是智能体](./0014-platform-is-not-an-agent.md)、[冲突裁决台账](../conflict-ledger.md)、[术语表](../glossary.md)、[OpenAPI 契约](../contracts/openapi.yaml)、[数据库 DDL](../data/database-ddl.sql)

## 背景

AgentVisor 平台上有两类完全不同的调用方：**人**（控制台操作者、外部业务系统集成者）和**机器**（被管理的智能体实例、平台内部服务）。这两类主体的信任模型不同：人通过 RBAC 与项目成员关系被授权，机器没有"人"的身份，只能以某个具体智能体或某个平台内部服务的身份行事。把它们压进同一套凭据模型，要么让机器获得不该有的权限，要么让人的会话语义被机器语义污染。

旧文档在这个问题上产生了多处契约级冲突：

| 冲突 | 旧文档的问题                                                            | 裁决                                                                                            |
| ---- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| C-04 | 没有接口级的认证矩阵，每个 OpenAPI operation 无法回答"谁可以调这个接口" | 定义 5 类认证主体，逐接口标注主体与权限点                                                       |
| C-13 | 凭证相关错误码归属不清，出向失效与入向拒绝混在一起                      | 出向 → `20003/20004`；入向拒绝 → HTTP 401 + `20003` + `details.upstream_status=401`，不新增码位 |
| C-14 | 注册请求体含 `credential_id`，但凭证挂在注册时才生成的 `agent_id` 下    | 入参固定为 `{manifest, dry_run?}`；凭证由平台生成，明文仅返回一次                               |
| C-15 | "API Key 哈希存储"与"平台必须持明文去调智能体"并存                      | 拆 `agent_credentials_inbound` / `agent_credentials_outbound` 两表                              |
| C-19 | 凭证的**类型**与**方向**从未定义                                        | `direction ∈ {inbound, outbound}`，`type ∈ {api_key, oauth2, mtls}`，入向另有 `bootstrap`       |
| C-39 | 心跳接口是否需要 `project_id`                                           | 心跳路径为 `/v1/agents/{agent_id}/heartbeat`，**无 project_id**                                 |
| C-40 | Agent Key 与路径 `agent_id` 不一致时以谁为准                            | **以 key 反查结果为准**，不一致返回 `40009`                                                     |
| C-46 | 没有 `users` 表，却到处存 `user_id` / `owner_id` / `actor_id`           | 外部 IdP（OIDC）负责用户，**平台不建 users 表**，相关列存 OIDC `sub`                            |

此外还有两条贯穿性的约束决定了本 ADR 的形状：

- **平台的调用方身份必须可反查**。C-32 裁决把 agent 级接口统一为 `/v1/projects/{project_id}/agents/{agent_id}/...`，路径里的 `project_id` 与 `agent_id` 都来自调用方，平台不能信任它们（否则就退化成"改个 URL 就能越权"）。
- **平台不能自己造轮子做身份**。C-46 已经裁定用户由外部 IdP 负责，因此平台侧**没有 `users` 表**，任何"给用户也发一把 API Key"的方案都会立刻与 C-46 冲突。

[术语表](../glossary.md) §4 已经把平台认证主体收敛为 5 类：User、Agent、Agent-bootstrap、Internal、Platform→Agent。[OpenAPI 契约](../contracts/openapi.yaml) 的 `components.securitySchemes` 相应声明了 4 个安全方案（`userJwt` / `agentKey` / `agentBootstrapKey` / `internalToken`），而 `Platform→Agent` 方向的出向凭证不走 HTTP 认证方案，而是在 Manifest 的 `auth` 段里以 `secret_ref` 引用形式声明。本 ADR 把这套方案固化为平台级决策，并明确每个方向的存储与校验规则。

## 决策

### 总体

1. **平台对外只承认 4 类凭据**，分别对应 4 个 `securityScheme`：

   | `securityScheme`    | 类型                   | 请求头                           | 语义                    |
   | ------------------- | ---------------------- | -------------------------------- | ----------------------- |
   | `userJwt`           | http / bearer / JWT    | `Authorization: Bearer <jwt>`    | 外部 IdP 签发的用户令牌 |
   | `agentKey`          | apiKey in header       | `X-Agent-Key`                    | 智能体级入向凭证        |
   | `agentBootstrapKey` | apiKey in header       | `X-Agent-Key`                    | 租户级 bootstrap key    |
   | `internalToken`     | http / bearer / opaque | `Authorization: Bearer <opaque>` | 服务间令牌，仅内部 RPC  |

2. **第 5 类主体 `Platform→Agent` 不在 OpenAPI 的 `securitySchemes` 中**。它是平台主动调用智能体时携带的出向凭证，由 Manifest 的 `auth` 段声明类型、由 `agent_credentials_outbound` 承载密文，方向是平台 → 智能体，与上述 4 类"调用方 → 平台"的方向相反。
3. **每个 OpenAPI operation 的 `security` 字段即为其认证主体**（C-38），与接口索引矩阵一一对应，CI 双向可检。当前契约中显式声明的组合是：
   - `registerAgent` / `validateManifest`：`agentBootstrapKey` 或 `userJwt`。
   - `heartbeat` / `reportStatus` / `reportAgentEvent`：仅 `agentKey`。
   - `getAgentConfig`：`agentKey` 或 `userJwt`（智能体拉配置、用户看配置）；`putAgentConfig`：仅 `userJwt`。
   - 其余 operation 走全局默认 `security: [userJwt]`。

### 用户方向

4. 用户身份由**外部 IdP（OIDC）负责，平台不建 `users` 表**（C-46）。平台只保存 OIDC `sub`：`projects.owner_id`、`project_members.user_id`、`audit_events.actor_id` 三列都存 `sub`。
5. JWT 必须至少包含 `sub` / `tenant_id` / `roles` / `projects` 四个 claim。claim 语义规范记录在 `docs/security/auth-security.md`（该文件尚未产出）。
6. JWT 校验失败分三类，对应三个不同的错误码，**不合并**：

   | 场景                                       | 错误码                  | HTTP | 语义                             |
   | ------------------------------------------ | ----------------------- | ---- | -------------------------------- |
   | 缺凭据 / 格式非法 / 凭据类型不适用于该接口 | `40002 UNAUTHENTICATED` | 401  | 认证没通过                       |
   | JWT 已过期                                 | `40006 TOKEN_EXPIRED`   | 401  | `retryable=true`，刷新后重试     |
   | 认证通过但权限不足                         | `40004 ROLE_FORBIDDEN`  | 403  | `details` 必带 `required_action` |

   `40004` 的语义**严格限定为 RBAC 判定失败**（C-01）。配额超限不得复用它。

### 智能体方向

7. **服务端一律以 key 反查出的 `agent_id` 为准，不信任 URL 路径中的 `agent_id`**（C-40、[术语表](../glossary.md) §4 规则）。不一致时返回 `40009 AGENT_KEY_MISMATCH`（HTTP 403，`details` 带 `agent_id`）。
8. **心跳接口路径不含 `project_id`**：`POST /v1/agents/{agent_id}/heartbeat`。因为 Agent Key 已唯一确定智能体，路径中的 `agent_id` 只作一致性校验（C-39）。同一原则适用于 `POST /v1/agents/{agent_id}/status`、`POST /v1/agents/{agent_id}/config`、`POST /v1/agents/{agent_id}/events`——这几个接口的 `security` 都是 `agentKey`。
9. **bootstrap key 是租户级的**：`agent_credentials_inbound.scope` 取值 `tenant` 即表示该凭证可为一个租户下的多个智能体首次注册服务；`scope='agent'` 的凭证则绑定单个 `agent_id`。bootstrap 凭证的 `type` 取值 `bootstrap`，只有入向表允许该取值。
10. **入向凭证只存单向哈希**：`agent_credentials_inbound.key_hash` 为 argon2id 哈希，单向不可逆；另存 `key_prefix`（如 `ak_live_ab12`）用于界面展示。平台**任何接口都不返回密钥明文或哈希**——`listCredentials` 的响应只含 `key_prefix`。
11. **`X-Agent-Key` 一个头承载两种语义**时，服务端按 `type` / `scope` 分流：`type='bootstrap'` 且 `scope='tenant'` 走 bootstrap 校验路径，`scope='agent'` 走 Agent Key 校验路径。二者不得互相降级——bootstrap key **不能**用于心跳与状态上报，Agent Key 也**不能**用于注册。

### 出向方向

12. **出向凭证由平台持有，必须可解密**，与入向不可逆哈希构成根本矛盾：入向只需要"证明你持有 key"，出向需要"把 key 交给智能体"。裁决采用**信封加密**（C-15）：密文存 `agent_credentials_outbound.ciphertext`（`BYTEA`），主密钥标识存 `kek_id`，`secret_ref` 指向密钥服务。
13. 出向凭证 `type ∈ {api_key, oauth2, mtls}`、`direction='outbound'`；入向 `type ∈ {api_key, mtls, bootstrap}`、`direction='inbound'`。两者共用 `cred_` ID 前缀但落在不同表。
14. **出向明文仅在创建 / 轮换响应返回一次**，与入向一致。`createCredential` 的响应在 `Credential` 基础上多一个 `key` 字段，描述为「明文，**仅本次返回**」。
15. Manifest 的 `auth` 段用 `oneOf` 四分支声明出向认证：

    | 分支      | 必填字段                            | 可选字段 |
    | --------- | ----------------------------------- | -------- |
    | `api_key` | `type` / `header` / `secret_ref`    | —        |
    | `oauth2`  | `type` / `token_url` / `secret_ref` | `scopes` |
    | `mtls`    | `type` / `secret_ref`               | `ca_ref` |
    | `none`    | `type`                              | —        |

    密钥本体不入 Manifest，只填引用。`secret_ref` 格式固定为 `secret://<scope>/<id>/<name>`，`scope ∈ platform|tenant|project|environment|deployment`。

16. **`auth.type=none` 仅允许非 prod 环境**（R-02）；**prod 环境强制 https**（R-08）。`none` 意味着平台调用该智能体时不携带任何出向认证。

### 平台 → 智能体方向的签名

17. 平台调用智能体时，除 `Authorization: Bearer <credential>` 外，还携带一组 `X-Platform-*` 请求头：`X-Platform-Request-Id`、`X-Platform-Trace-Id`、`X-Platform-Agent-Id`、`X-Platform-Project-Id`、`X-Platform-Environment`、`X-Platform-Capability`、`X-Platform-Timestamp`、`X-Platform-Signature`。
18. 智能体侧校验平台签名失败 → HTTP 401 + `40010 SIGNATURE_INVALID`；`X-Platform-Timestamp` 与服务端时间差超过允许窗口（默认 ±300s）→ HTTP 401 + `40011 SIGNATURE_EXPIRED`。这与智能体访问平台时的 `40008` 构成方向对称的两套码。

### 内部方向

19. 内部服务互调使用 `internalToken`（opaque bearer），**不进入对外 OpenAPI 契约**——当前 `internalToken` 只在 `securitySchemes` 中声明，没有任何对外 operation 引用它。
20. 平台内部服务之间的调用**不走 Agent 契约**（C-59，见 [ADR-0014](./0014-platform-is-not-an-agent.md)）。内部令牌不参与智能体能力调用路径，也不产生 `call_records` 记录。

### 凭证轮换与吊销

21. **轮换端点**为 `POST /v1/projects/{project_id}/agents/{agent_id}/credentials/{cred_id}/rotate`，语义是「生成新凭证，**旧凭证保留双活窗口**（默认 2 × heartbeat_interval_sec），双活期内新旧均有效，之后旧凭证自动失效。新明文仅本次返回。」
22. **轮换链可追溯**：两张凭证表都有 `rotated_from` 自引用列，指向被轮换掉的上一把凭证。
23. **吊销**把凭证 `status` 置为 `revoked`（取值 `active` / `revoked` / `expired`），并记录 `revoked_at`。

### 错误码归属总表

24. 凭证类失败的归属规则（C-13）：

    | 场景                                              | code                       | HTTP | `details`                                           |
    | ------------------------------------------------- | -------------------------- | ---- | --------------------------------------------------- |
    | 出向凭证被智能体拒绝                              | `20003 CREDENTIAL_INVALID` | 401  | `direction=outbound`                                |
    | 入向侧智能体拒绝平台签名或 Agent Key              | `20003 CREDENTIAL_INVALID` | 401  | `direction=inbound`、`upstream_status=401`          |
    | 凭证超过 `expires_at`                             | `20004 CREDENTIAL_EXPIRED` | 410  | `direction`、`expired_at`                           |
    | `X-Agent-Key` 不存在 / 已吊销 / 已过期 / 格式非法 | `40008 AGENT_KEY_INVALID`  | 401  | `reason ∈ {not_found, revoked, expired, malformed}` |
    | Agent Key 与路径 `agent_id` 不匹配                | `40009 AGENT_KEY_MISMATCH` | 403  | `agent_id`                                          |
    | 平台签名校验失败                                  | `40010 SIGNATURE_INVALID`  | 401  | —                                                   |
    | 平台签名时间戳超窗                                | `40011 SIGNATURE_EXPIRED`  | 401  | `window_sec`、`server_time`                         |

    入向拒绝**不为此场景新增码位**（C-13）——这是本表最容易被违反的一条纪律。

25. **配额与速率分属两个码**：短窗口速率超限用 `10006 RATE_LIMITED`（HTTP 429，响应必须带 `X-RateLimit-Limit` / `X-RateLimit-Remaining` / `X-RateLimit-Reset` / `Retry-After` 四个头）；长窗口配额耗尽用 `40007 QUOTA_EXCEEDED`（HTTP 429，`details` 带 `scope` / `limit` / `used` / `window` / `reset_at`）。C-01 明确 `40004` 不得用来表达配额超限。

### 认证与授权的先后顺序

26. 平台对每个请求按固定顺序处理，**先认证、后授权、最后限流与配额**：

    | 阶段           | 判定内容                                  | 失败错误码                            |
    | -------------- | ----------------------------------------- | ------------------------------------- |
    | 1. 认证        | 凭据存在、格式合法、未过期、未吊销        | `40002` / `40006` / `40008` / `20004` |
    | 2. 主体定位    | 反查出 `agent_id` / `sub`，与路径参数比对 | `40009`                               |
    | 3. 租户边界    | 主体所属租户与目标资源租户一致            | `40003 TENANT_FORBIDDEN`              |
    | 4. 项目边界    | 主体是目标项目成员                        | `40001 PROJECT_FORBIDDEN`             |
    | 5. 角色权限    | 角色包含所需权限点                        | `40004 ROLE_FORBIDDEN`                |
    | 6. 环境边界    | 目标环境允许该操作                        | `40005 ENV_FORBIDDEN`                 |
    | 7. 限流 / 配额 | 短窗口速率与长窗口配额                    | `10006` / `40007`                     |

    第 1 步失败时**不进入**第 2 步——凭据无效时无从反查主体，也就无从判断路径里的 `agent_id` 是否匹配；此时必须返回 `40008` 而不是 `40009`。

27. **跨租户命中写审计**。第 3 步判定跨租户时，除返回 `40003` 外还要写一条 `audit_events`，`action=permission.change`（C-10）。

### 密钥材料的可见边界

28. 平台内部对"谁能看见密钥明文"划一条硬边界：

    | 场景               | 明文是否可见                          | 落点                                                       |
    | ------------------ | ------------------------------------- | ---------------------------------------------------------- |
    | 注册响应           | 可见一次                              | `RegisterResponse.credential.key`                          |
    | 创建凭证响应       | 可见一次                              | `createCredential` 响应的 `key` 字段                       |
    | 轮换凭证响应       | 可见一次                              | `rotateCredential` 响应的 `key` 字段                       |
    | 凭证列表           | 不可见                                | 只返回 `key_prefix`                                        |
    | 智能体拉取自身配置 | 不可见                                | `getAgentConfig` 返回的是逐层合并后的配置项，密钥不在其中  |
    | 数据库             | 入向只有哈希；出向只有密文 + `kek_id` | `agent_credentials_inbound` / `agent_credentials_outbound` |

29. **凭证哈希不入日志、不入审计详情**。`audit_events.detail` 是 JSONB，必须在写入前剥离任何与 `key_hash` / `ciphertext` 相关的字段。

## 备选方案

### 方案 A：四类凭据并列，出向凭证另计（选定）

- **优点**：
  - 信任模型分离清晰——人的凭据可携带角色与项目列表，机器的凭据只绑定具体智能体，两者不可能互相提权。
  - 入向单向哈希与出向信封加密各自成立，不需要一种存储形态同时满足"可验证"与"可还原"这两个互斥要求。
  - bootstrap key 让"先注册、后拿 Agent Key"的自举链路成立，且自举能力可被单独吊销——吊销一个 bootstrap key 不会连带吊销该租户下所有已注册智能体的 Agent Key。
  - 内部令牌与对外凭据在形态上就不同（opaque vs JWT），从材料上就难以混淆。
- **缺点**：
  - 凭据种类多，接入文档与 SDK 需要分别处理；同一个请求头 `X-Agent-Key` 承载两种语义，服务端必须靠 `scope` 与 `type` 分流，排查问题时容易误判。
  - 主体矩阵需要人工维护在每份契约里；漏标一处 `security` 就会变成未授权端点。
- **否决原因**：不否决，即选定方案。选它的理由是：它把"谁能做什么"直接编码进凭据类型，且每种凭据的存储形态都由其使用方向唯一确定，不存在二义。

### 方案 B：全部统一为 OIDC JWT

- **优点**：只有一种令牌格式，鉴权中间件只有一套；JWT 自带过期与吊销声明；与外部 IdP 的集成路径唯一。
- **缺点**：
  - 智能体没有"人"的身份，却被迫持有带 `roles` / `projects` claim 的令牌——要么给机器发一个虚拟角色（等于把 RBAC 体系复制一份到机器侧），要么让所有智能体令牌都缺失授权 claim，鉴权中间件要写两套分支。
  - 智能体需要**离线可用**的长期凭据：Manifest 的 `health.heartbeat_interval_sec` 上限 300s、`offline_timeout_sec` 上限 900s，实例可能长时间无交互，OIDC 的短生命周期访问令牌无法承载心跳场景。
  - 机器持有 IdP 客户端凭据会把外部 IdP 的可用性引入智能体心跳链路。
- **否决原因**：OIDC 解决的是"人的身份"，智能体是"能力的持有者"，二者不是同一个问题；强行统一会让 RBAC 与机器身份两套语义互相污染。

### 方案 C：平台自建用户表 + 会话 + 统一 API Key

- **优点**：完全不依赖外部 IdP，登录、密码、会话都在平台内闭环；IdP 不可用时仍可登录。
- **缺点**：平台要自己承担密码存储、找回、MFA、密码策略、会话吊销的全部安全责任；与组织已有的 IdP 重复建设，且无法把控制台访问纳入企业的统一登录与离职即断策略。
- **否决原因**：重复造轮子，且**直接违反 C-46 裁决**——该裁决已明确"外部 IdP（OIDC）负责用户，平台不建 users 表"。方案 C 的核心主张就是被裁掉的。

### 方案 D：单一通用 API Key 通吃（用户 / 智能体 / 服务间）

- **优点**：实现最简单，一种 key 一种校验逻辑；发放流程统一；运维的心智负担最小。
- **缺点**：
  - 用户凭据与机器凭据权限无法区分——持有 key 的调用方既可能有人的权限又可能有智能体的权限，无法实现"智能体只调自己的接口"（C-04 的逐接口主体标注无从落地）。
  - 服务间令牌与对外 key 同源时，一旦泄漏即可从外部直接调用内部 RPC，违反 `internalToken`「不对外暴露」的定位。
  - 凭据吊销粒度失控：轮换一个共享 key 会同时打断所有调用方，无法只吊销一台实例的凭据。
- **否决原因**：一个 key 承载一种权限模型，无法同时表达"人的 RBAC"和"机器的能力归属"；与 C-04 要求的逐接口主体标注直接冲突。

## 影响与后果

### 正面

- **每个接口的调用方集合可静态判定**。OpenAPI 中每个 operation 的 `security` 字段就是它的认证主体集合：`registerAgent` 同时接受 `agentBootstrapKey` 与 `userJwt`；`heartbeat` / `reportStatus` / `reportAgentEvent` 只接受 `agentKey`；`getAgentConfig` 同时接受 `agentKey` 与 `userJwt`。鉴权缺陷因此可以在 CI 里被比对出来，而不是等到线上越权。
- **"不信任路径参数"成为平台通则**。Agent Key 反查是唯一身份来源，`40009` 把"路径里的 `agent_id` 与 key 不匹配"变成显式错误而不是静默放行；与 C-32 把 agent 级接口收敛为 `/v1/projects/{project_id}/agents/{agent_id}/...` 的路径改造配套，形成"路径只用于寻址、身份只来自凭据"的一致模型。
- **入向凭证的泄露面被压到最低**。平台侧只存 argon2id 单向哈希，数据库被读走也无法反推出可用的 `X-Agent-Key`；出向凭证单独走信封加密，KEK 与密文分离，`kek_id` 独立列使得 KEK 轮换不需要重加密全部业务密文。
- **密钥明文一次性下发**消除了"平台定期把明文交给智能体"的通道。注册响应与凭证创建 / 轮换响应是仅有的下发点，其余接口一律不返回明文或哈希。
- **配额与速率语义分离**，`10006` 与 `40007` 各有明确触发条件与各自的 `details` 形状，客户端能据此选择"退避重试"还是"提额"。
- **审计链完整**。`audit_events.actor_type` 的取值包含 `user` / `system` / `agent`，使得用户操作、平台自动行为、智能体上报三类主体产生的写操作落在同一张审计表里，可按 `actor_type` 区分。

### 负面 / 代价

- **凭据种类多**，SDK 与接入文档要分别处理 4 类主体；`X-Agent-Key` 一个头承载两种语义，调试时必须先看 `scope` / `type` 才能判断是 bootstrap 还是 agent 级凭证。
- **bootstrap key 的生命周期管理是新的运维负担**。租户级 bootstrap key 一旦泄漏，攻击者可以为该租户下任意智能体名发起注册尝试；平台需要明确 bootstrap key 的发放对象、保管方与吊销时机。
- **出向凭证可解密意味着平台承担密钥托管责任**，需要 KMS 可用性（否则 `50007 SECRET_UNAVAILABLE`）、KEK 轮换流程与审计。`secret_ref` 指向的密钥服务是平台侧的额外依赖。
- **`40009` 的存在本身是代价**：调用方必须容忍"URL 写对了却仍然被拒"，因为真实身份始终来自凭据。SDK 侧若缓存了 `agent_id` 而 key 已轮换到别的智能体，会得到 403 而不是 404，排障必须先看凭据。
- **JWT 依赖外部 IdP 的可用性**。IdP 不可用时用户无法登录，但智能体链路（Agent Key）不受影响——这是有意的不对称，代价是平台需要两条独立的可观测路径。
- **`internalToken` 目前只声明未使用**。契约里存在一个没有任何 operation 引用的安全方案，容易被误读为"内部接口已对外开放"，需要文档显式说明。
- **凭据与租户隔离耦合**。Agent Key 反查出的 `agent_id` 还要再经过 `tenant_id` 一致性校验（C-10 的三层隔离：应用层 `ctx` → `tenant_id` 条件 → RLS 兜底），排障时需要同时确认凭据、租户与项目三层。

### 后续需要做的

1. 在 `docs/security/auth-security.md`（尚未产出）中写明 JWT claim 规范：`sub` / `tenant_id` / `roles` / `projects` 的类型、来源与校验顺序，以及 `projects` 与 `project_members` 的关系；`openapi.yaml` 的 `userJwt` 描述已引用该文件，产出后需回填链接使其成为有效相对链接。
2. 在 `docs/security/rate-quota.md`（尚未产出）中写明 `10006`（滑动窗口，默认 1s/1min）与 `40007`（长窗口配额）的触发边界、配额存储位置（`projects.settings.rate_limits` 与 `platform_settings` 表，见 C-55）与恢复语义。
3. 为 bootstrap key 补充发放路径定义：当前 `createCredential` 走 `POST /v1/projects/{project_id}/agents/{agent_id}/credentials`，其 `CredentialCreate` 请求体要求 `direction` + `type`，尚未覆盖租户级 bootstrap key（`scope='tenant'`）的发放入口；需在 `docs/security/auth-security.md` 中固定其创建、轮换与吊销策略，并在 OpenAPI 中补上对应 operation 或明确说明复用现有路径。
4. 在 `docs/contracts/openapi.yaml` 的 `internalToken` 描述中补一句「本安全方案不对应任何对外 operation；内部 RPC 不在本契约范围内」，避免读者误认为存在对外的内部接口。
5. 在 `docs/security/roles-permissions.md`（尚未产出）中把 5 类认证主体映射到 6 个角色（`project_owner` / `project_admin` / `developer` / `operator` / `invoker` / `viewer`）与具体权限点，并明确"智能体主体不参与 RBAC"，补齐 C-04 / C-44 / C-45 要求的权限矩阵全量重画。
6. 为凭证类错误码补齐 `details` 的一致性：`20003` 的 `details.direction` 在出向失败时固定为 `outbound`、入向拒绝时固定为 `inbound` 并附 `details.upstream_status=401`；该约定已写入 `error-codes.yaml`，需在接口错误处理实现中逐处对齐，避免同一码出现两种 `details` 形状。
7. 在 `docs/contracts/adapter-contract.md`（尚未产出）中固定出向请求头 `X-Platform-Signature` 的签名算法与 `X-Platform-Timestamp` 的 ±300s 时间窗取值，并写明智能体侧返回 `40010` / `40011` 时的 `details` 字段要求。
