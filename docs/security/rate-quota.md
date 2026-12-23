# 限流与配额

> 短窗口**速率**（`10006`）与长窗口**配额**（`40007`）的触发边界、限流维度、算法、存储位置与响应头的唯一真源。

**真源状态**：本文档是「限流维度 → 算法 → 存储 → 响应」的唯一真源；错误码数值引用 [error-codes.yaml](../contracts/error-codes.yaml)，限流默认值引用 [database-ddl.sql](../data/database-ddl.sql) 的 `platform_settings` 种子与 [配置清单 §10](../operations/config-env.md) 的 `RATE_LIMIT_*`，本文档只做解释与约束。

## 相关

- [认证与安全](./auth-security.md) —— 认证流水线的第 7 步（限流与配额）
- [角色与权限](./roles-permissions.md) —— `40004` 与 `40007` 的语义边界
- [多租户隔离](../domain/tenancy-isolation.md) —— 限流键的租户维度
- [错误码真源](../contracts/error-codes.yaml) —— `10006` / `40007` 定义
- [配置清单 §10](../operations/config-env.md) —— `RATE_LIMIT_*` 环境变量
- [数据库 DDL](../data/database-ddl.sql) —— `platform_settings` / `projects.settings`

---

## 1. 速率 vs 配额：C-01 裁决

这是本平台最容易混淆的一对概念。二者**都是 HTTP 429**，但语义、窗口、恢复方式和客户端处置完全不同。

| 维度           | 速率（Rate Limit）                                                                             | 配额（Quota）                                  |
| -------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| 错误码         | `10006 RATE_LIMITED`                                                                           | `40007 QUOTA_EXCEEDED`                         |
| HTTP           | **429**                                                                                        | **429**                                        |
| 码段           | `1xxxx`（通用 / 参数 / 限流）                                                                  | `4xxxx`（认证 / 授权 / 配额 / 租户边界）       |
| 窗口           | **短窗口**，滑动窗口，默认 1s / 1min                                                           | **长窗口**，周期累计（按周期重置）             |
| 衡量对象       | **单位时间内的请求次数 / 并发连接数**                                                          | **周期内的累计用量**（调用量 / 存储 / 任务数） |
| 超限后的恢复   | 等待窗口滑出，**秒级 ~ 分钟级**自动恢复                                                        | 等待周期重置，或**提额**（人工 / 商务）        |
| `retryable`    | `true`                                                                                         | `false`                                        |
| `fatal`        | `false`                                                                                        | `true`                                         |
| `details` 必填 | `scope`, `reset_at`                                                                            | `scope`, `limit`, `used`, `reset_at`           |
| `details` 可选 | `limit`, `remaining`                                                                           | `window`                                       |
| 响应头         | **必须**带 `X-RateLimit-Limit` / `X-RateLimit-Remaining` / `X-RateLimit-Reset` / `Retry-After` | 无强制要求                                     |
| 客户端处置     | 指数退避后重试                                                                                 | **不要重试**；提额或等周期重置                 |
| 存储位置       | Redis 计数器（滑动窗口）                                                                       | `projects.settings.rate_limits` + 用量累计存储 |

> **规则 RQ-01**：`40004 ROLE_FORBIDDEN` **不得**用于表达配额超限。C-01 裁决新增 `40007` 正是为此。`40004` 的语义严格限定为 RBAC 判定失败（返回 **403**）。
>
> **规则 RQ-02**：`10006` 与 `40007` **不得互换**。两者 HTTP 都是 429，但 `details` 形状不同，客户端据此选择"退避重试"还是"提额"（CF-12）。
>
> **规则 RQ-03**：`10006` 的响应**必须**带四个头，缺一即为实现缺陷。OpenAPI 的 `RateLimited` 响应已声明这四个头。

### 1.1 判定示例

| 场景                                           | 返回                                                               |
| ---------------------------------------------- | ------------------------------------------------------------------ |
| 1 秒内第 101 次项目级调用（`project_qps=100`） | `10006`（429），`Retry-After: 1`                                   |
| 当日项目调用量已达配额上限                     | `40007`（429），`details.used == details.limit`，`retryable=false` |
| 用户角色不足                                   | `40004`（**403**），`details.required_action`                      |
| 智能体并发达 `max_concurrency`                 | `30006 AGENT_OVERLOADED`（**503**），不是 429                      |

---

## 2. 限流维度

平台按 **6 个维度**分别限流。每个维度独立计数、独立拒绝。

| #   | 维度                 | 配置键                           | 默认值            | 作用域 | 计数对象                                      | 超限错误码           |
| --- | -------------------- | -------------------------------- | ----------------- | ------ | --------------------------------------------- | -------------------- |
| D1  | 项目级 QPS           | `project_qps`                    | `100`             | 项目   | 该项目下所有 API 请求                         | `10006`（429，速率） |
| D2  | 智能体级 QPS         | `agent_qps`                      | `10`              | 智能体 | 该智能体的调用请求（invoke / stream / debug） | `10006`（429，速率） |
| D3  | 项目级并发流连接数   | `stream_connections_per_project` | `50`              | 项目   | 同时保持的 SSE 连接数                         | `40007`（429，配额） |
| D4  | 项目级在途异步任务数 | `async_tasks_per_project`        | `1000`            | 项目   | `tasks.status ∈ {pending, running}` 的任务数  | `40007`（429，配额） |
| D5  | 项目级每分钟注册次数 | `register_per_min_per_project`   | `10`              | 项目   | `registerAgent` + `createAgentVersion` 次数   | `10006`（429，速率） |
| D6  | 请求体大小           | `max_payload_bytes`              | `1048576`（1 MB） | 全局   | 单请求体字节数                                | `10007`（413，体积） |

> D6 不是速率/配额，而是**体积上限**，超限返回 `10007 PAYLOAD_TOO_LARGE`（**413**），不属 429 语义。列在此处是为了与 `rate_limits.default` 的键位保持一致。
>
> **D3 / D4 为什么是 `40007` 而不是 `10006` 或 `30006`**（[C-106](../conflict-ledger.md)）：`10006` 的语义是「短窗口**速率**超限」，计数对象是单位时间内的请求次数；而 D3 / D4 的计数对象是「**同时保持**的连接数」与「**在途**的任务数」——是水位不是速率，没有滑动窗口。`40007` 的定义原文是「长窗口配额（项目级调用量 / 存储 / **任务数**）耗尽」，与 D4 逐字吻合，D3 是同一层级的项目级容量配额。`30006` 的 `details` 必填 `agent_id` / `max_concurrency`，语义是「智能体自己扛不住」，与「项目配额耗尽」不是一回事（规则 RQ-14）。

### 2.1 智能体自述速率与平台实际速率

Manifest 的 `resources.rate_limit_qps` 是智能体**自述的建议 QPS**（`0` 表示不声明）。

> **规则 RQ-04**：平台实际生效的智能体级 QPS = **min(平台/项目配置的 `agent_qps`, `resources.rate_limit_qps`)**（`resources.rate_limit_qps > 0` 时）。智能体自述值只能**收紧**不能放宽平台限制。
>
> **规则 RQ-05**：能力级并发上限 `resources.capability_max_concurrency` 覆盖实例级 `resources.max_concurrency`；达到上限返回 `30006 AGENT_OVERLOADED`（503），**不**占用 429 语义。

---

## 3. 存储位置与优先级链

### 3.1 三层配置

| 层        | 位置                                             | 作用范围     |
| --------- | ------------------------------------------------ | ------------ |
| L1 项目级 | `projects.settings.rate_limits`（JSONB）         | 单个项目覆盖 |
| L2 平台级 | `platform_settings` 表，键 `rate_limits.default` | 全平台默认   |
| L3 进程级 | `RATE_LIMIT_*` 环境变量                          | 进程级兜底   |

> **规则 RQ-06**：优先级链为 **项目 `settings.rate_limits` > `platform_settings.rate_limits.default` > `RATE_LIMIT_*` 环境变量**（CF-13）。
>
> **规则 RQ-07**：进程级环境变量**不覆盖** `platform_settings` 中的业务可配值；两者是不同层。环境变量只在项目级与平台级都未配置该项时生效。

### 3.2 平台级默认值（DDL 种子）

```json
{
  "project_qps": 100,
  "agent_qps": 10,
  "stream_connections_per_project": 50,
  "async_tasks_per_project": 1000,
  "register_per_min_per_project": 10,
  "max_payload_bytes": 1048576
}
```

来源：[database-ddl.sql](../data/database-ddl.sql) 的 `platform_settings` 种子键 `rate_limits.default`。

### 3.3 项目级覆盖

```sql
-- 项目级覆盖示例：把该项目 QPS 收紧到 200，agent_qps 收紧到 20
UPDATE projects
   SET settings = jsonb_set(
         jsonb_set(settings, '{rate_limits,project_qps}', '200'::jsonb, true),
         '{rate_limits,agent_qps}', '20'::jsonb, true)
 WHERE id = 'prj_XXXXXXXXXXXXXXXXXXXXXXXXXX'
   AND tenant_id = 'tn_XXXXXXXXXXXXXXXXXXXXXXXXXX';
```

> **规则 RQ-08**：项目级覆盖**只能收紧不能放宽**平台默认。项目级配置项的值 > 平台默认值时，平台按平台默认值执行（防止租户自行放大平台承诺的容量）。收紧方向由平台配置项的 `max_allowed` 语义承载，实现时读取时做上界裁剪。

### 3.4 计数器存储

| 项         | 位置                                                            | 说明                   |
| ---------- | --------------------------------------------------------------- | ---------------------- |
| 速率计数器 | Redis，键前缀 `RATE_LIMIT_REDIS_KEY_PREFIX`（默认 `visor:rl:`） | 滑动窗口计数           |
| 配额计数器 | Redis + 平台用量累计存储                                        | 按周期累计             |
| 配置       | PostgreSQL（`projects.settings` / `platform_settings`）         | 只存**阈值**，不存计数 |

> **规则 RQ-09**：配置在 PostgreSQL，计数在 Redis。Redis 只存"当前用量"，**不存阈值**——阈值每次从配置层读取，避免"改配置但计数器里还是旧阈值"。
>
> **规则 RQ-10**：Redis 不可用时，限流判定**降级为拒绝（fail-closed）**并打 `50002 DEPENDENCY_UNAVAILABLE` 告警；**不得**降级为放行（[配置清单 §3](../operations/config-env.md)）。
>
> **规则 RQ-11**：Redis 键必须包含 `tenant_id` 与 `project_id`，否则跨租户共用计数器会互相影响：

```
visor:rl:{tenant_id}:{project_id}:{dimension}:{window_key}
visor:rl:{tenant_id}:{agent_id}:agent_qps:{window_key}
```

---

## 4. 限流算法

### 4.1 速率算法（滑动窗口）

| 项                      | 规则                                                               |
| ----------------------- | ------------------------------------------------------------------ |
| 窗口长度                | `RATE_LIMIT_WINDOW_SEC`（默认 `60` 秒）。另有 1 秒级的瞬时保护窗口 |
| 计数方式                | 滑动窗口（sliding window），按时间片计数                           |
| 判定                    | 当前窗口内计数 ≥ 阈值 → 拒绝                                       |
| `X-RateLimit-Limit`     | 该维度的阈值                                                       |
| `X-RateLimit-Remaining` | 当前窗口剩余可用次数（≥ 0）                                        |
| `X-RateLimit-Reset`     | 窗口重置的 Unix 秒时间戳                                           |
| `Retry-After`           | 建议等待秒数（整数）                                               |

```text
窗口切分：window_key = floor(now / WINDOW_SEC)
计数键：  rl:{tenant}:{scope}:{dim}:{window_key}
判定：    count(INCR rl_key) > limit → 拒绝
剩余：    remaining = max(0, limit - count)
重置：    reset_at = (window_key + 1) * WINDOW_SEC
```

> **规则 RQ-12**：`X-RateLimit-*` 三个头与 `Retry-After` **必须同时**出现在 429 响应中。`Retry-After` 的值 = `max(1, reset_at - now)`。

### 4.2 配额算法（周期累计）

| 项                 | 规则                                           |
| ------------------ | ---------------------------------------------- |
| 周期               | 自然周期（日 / 月 / 项目自定义），由配额项定义 |
| 计数方式           | 周期内累计计数，周期边界归零                   |
| 判定               | 已用量 + 本次用量 > 配额 → 拒绝                |
| `details.scope`    | 配额作用域，如 `project` / `tenant` / `agent`  |
| `details.limit`    | 配额上限                                       |
| `details.used`     | 周期内已用量                                   |
| `details.window`   | 周期标识（如 `2026-12`）                       |
| `details.reset_at` | 周期重置时间                                   |

```text
周期键：  q:{tenant}:{scope}:{dimension}:{period}
判定：    used = GET q_key ; if (used + 1) > limit → 40007 ; else INCR
重置：    reset_at = 周期结束时刻
```

> **规则 RQ-13**：配额超限是 `fatal=true`——对编排执行而言命中配额超限**终止流程**并触发补偿，不是可重试的瞬时故障。

### 4.3 与负载因子的关系

> 「项目容量超限」是 D3 / D4 的归属（[C-106](../conflict-ledger.md)）；它与「配额超限」共用 `40007`，但语义不同——前者是**水位**（连接数 / 在途任务数），后者是**周期累计用量**。

| 因子         | 语义                                | 超限错误码 | HTTP |
| ------------ | ----------------------------------- | ---------- | ---- |
| 速率超限     | 单位时间请求太多                    | `10006`    | 429  |
| 配额超限     | 周期累计用量超了                    | `40007`    | 429  |
| 项目容量超限 | 项目级并发连接数 / 在途任务数超上限 | `40007`    | 429  |
| 并发超限     | 智能体并发达上限                    | `30006`    | 503  |
| 请求体过大   | 单请求体积超限                      | `10007`    | 413  |
| 智能体离线   | 派生 `runtime_status = offline`     | `30001`    | 503  |
| 智能体已禁用 | 部署期望态 `disabled`               | `20014`    | 403  |

> **规则 RQ-14**：这七种"拒绝"的错误码**不得**混用。限流是"你太快"，配额是"你用超了"，并发是"对方扛不住"，体积是"你发太大了"，离线是"对方不在"，禁用是"对方被关了"。

---

## 5. 响应头规范

### 5.1 必须携带的头

| 头                      | 类型    | 语义             | 何时出现              |
| ----------------------- | ------- | ---------------- | --------------------- |
| `X-RateLimit-Limit`     | integer | 该维度阈值       | **成功与 429 都要带** |
| `X-RateLimit-Remaining` | integer | 当前窗口剩余次数 | **成功与 429 都要带** |
| `X-RateLimit-Reset`     | integer | 窗口重置 Unix 秒 | **成功与 429 都要带** |
| `Retry-After`           | integer | 建议等待秒数     | **仅 429 带**         |

> **规则 RQ-15**：成功响应也带前三个头。客户端据此可以**主动降速**，而不必等到被拒。
>
> **规则 RQ-16**：多个维度同时命中时，按 D1 → D6 的顺序取**第一个命中**的维度作为拒绝原因；响应头反映**该维度**的阈值与剩余量。

### 5.2 429 响应示例

```bash
curl -i -X POST \
  https://api.agentvisor.dev/v1/projects/prj_XXXXXXXXXXXXXXXXXXXXXXXXXX/agents/agt_XXXXXXXXXXXXXXXXXXXXXXXXXX/invoke \
  -H "Authorization: Bearer $JWT" \
  -H "Content-Type: application/json" \
  -d '{"capability":"review_contract","input":{}}'
```

```http
HTTP/1.1 429 Too Many Requests
Content-Type: application/json
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1765622460
Retry-After: 3
```

```json
{
  "code": 10006,
  "message": "rate limited",
  "data": null,
  "trace_id": "tr_XXXXXXXXXXXXXXXXXXXXXXXXXX",
  "request_id": "req_XXXXXXXXXXXXXXXXXXXXXXXXXX",
  "timestamp": "2026-12-12T10:00:00Z",
  "details": {
    "scope": "project:prj_XXXXXXXXXXXXXXXXXXXXXXXXXX",
    "limit": 100,
    "remaining": 0,
    "reset_at": "2026-12-12T10:00:03Z"
  }
}
```

### 5.3 配额超限响应示例

```http
HTTP/1.1 429 Too Many Requests
Content-Type: application/json
```

```json
{
  "code": 40007,
  "message": "quota exceeded",
  "data": null,
  "trace_id": "tr_XXXXXXXXXXXXXXXXXXXXXXXXXX",
  "request_id": "req_XXXXXXXXXXXXXXXXXXXXXXXXXX",
  "timestamp": "2026-12-12T10:00:00Z",
  "details": {
    "scope": "project:prj_XXXXXXXXXXXXXXXXXXXXXXXXXX",
    "limit": 100000,
    "used": 100000,
    "window": "2026-12",
    "reset_at": "2027-01-01T00:00:00Z"
  }
}
```

> **规则 RQ-17**：`10006` 与 `40007` 的响应**结构相同**（统一包络 6 项 + 可选 `details`），但 `code` 与 `details` 字段集不同。`40007` 的 `details` **必须**带 `scope` / `limit` / `used` / `reset_at`，`10006` 的 `details` **必须**带 `scope` / `reset_at`。

---

## 6. 维度与接口的对应

| 维度                                | 命中哪些 operation                               | 说明                                       |
| ----------------------------------- | ------------------------------------------------ | ------------------------------------------ |
| D1 `project_qps`                    | 全部 65 个 operation                             | 项目级总闸门                               |
| D2 `agent_qps`                      | `invokeAgent`, `invokeAgentStream`, `debugAgent` | 按**反查出的** agent_id 计数，不按路径参数 |
| D3 `stream_connections_per_project` | `invokeAgentStream`, `streamEvents`              | 按并发连接数，不按请求数；超限 `40007`     |
| D4 `async_tasks_per_project`        | `invokeAgent`（`options.async=true`）            | 按在途任务数；任务结束即释放；超限 `40007` |
| D5 `register_per_min_per_project`   | `registerAgent`, `createAgentVersion`            | 按分钟窗口                                 |
| D6 `max_payload_bytes`              | 全部带请求体的 operation                         | 超限 `10007`（413）                        |

> **规则 RQ-18**：D2 的计数键必须使用**从凭据反查出的 `agent_id`**，不得使用路径参数中的 `agent_id`——否则伪造路径可以绕过或污染别人的计数桶（AS-07 同源规则）。
>
> **规则 RQ-19**：D4 在**创建任务时占用**，在任务进入终态（`succeeded` / `failed` / `canceled` / `timeout`）时释放。任务超 24h 未完成由回收机制置 `timeout`（C-56），同时释放配额。

---

## 7. 生效时机

限流与配额的判定位于认证流水线的**第 7 步**——在认证、主体定位、租户边界、项目边界、角色权限、环境边界全部通过之后。

```
1 认证 → 2 主体定位 → 3 租户边界 → 4 项目边界 → 5 角色权限 → 6 环境边界 → 7 限流 / 配额
```

> **规则 RQ-20**：限流**不替代**鉴权。未认证的请求在第 1 步就返回 `40002` / `40008`，**不会**消耗限流计数——否则攻击者可以用无效凭据把正常用户的配额耗光。
>
> **规则 RQ-21**：角色权限不足（`40004`）的请求同样**不消耗**限流计数。但**合法**的调用超限（`10006`）**会**消耗计数——这是限流的定义。

---

## 8. 可执行检查

### 8.1 读取生效阈值

```sql
-- 平台默认
SELECT value FROM platform_settings WHERE key = 'rate_limits.default';

-- 项目级覆盖（只看本项目）
SELECT settings->'rate_limits' AS rate_limits
  FROM projects
 WHERE id = 'prj_XXXXXXXXXXXXXXXXXXXXXXXXXX'
   AND tenant_id = 'tn_XXXXXXXXXXXXXXXXXXXXXXXXXX';
```

### 8.2 断言 Redis 不可用时 fail-closed

```bash
# 停掉 Redis 后发起一个合法请求，期望 50002 或 429，绝不能 200
curl -s -o /dev/null -w '%{http_code}\n' \
  -X GET "https://api.agentvisor.dev/v1/projects/$PRJ" \
  -H "Authorization: Bearer $JWT"
```

### 8.3 断言 429 带齐四个头

```bash
curl -si -X POST "https://api.agentvisor.dev/v1/projects/$PRJ/agents/$AGT/invoke" \
  -H "Authorization: Bearer $JWT" -H 'Content-Type: application/json' \
  -d '{"capability":"review_contract","input":{}}' \
  | grep -Ei '^(HTTP/|X-RateLimit-|Retry-After)'
```

期望输出同时包含 `429`、`X-RateLimit-Limit`、`X-RateLimit-Remaining`、`X-RateLimit-Reset`、`Retry-After`。

### 8.4 断言 10006 与 40007 不混用

```bash
# 配额超限的响应体 code 必须是 40007，且 details 必带 used
curl -s -X POST "https://api.agentvisor.dev/v1/projects/$PRJ/agents/$AGT/invoke" \
  -H "Authorization: Bearer $JWT" -H 'Content-Type: application/json' \
  -d '{"capability":"review_contract","input":{}}' \
  | jq -r 'select(.code==429) | .code, .details.used'
```

---

## 9. 自检清单

- [ ] 429 响应必带 `X-RateLimit-Limit` / `X-RateLimit-Remaining` / `X-RateLimit-Reset` / `Retry-After`（RQ-03 / RQ-16）
- [ ] 成功响应也带前三个限流头（RQ-15）
- [ ] 短窗口超限返回 `10006`，长窗口配额超限返回 `40007`，二者不互换（RQ-02）
- [ ] `40004` 未被用于表达配额超限（RQ-01）
- [ ] 阈值读取优先级：项目 > 平台 > 环境变量（RQ-06 / RQ-07）
- [ ] Redis 键含 `tenant_id` + `project_id` / `agent_id`（RQ-11）
- [ ] Redis 不可用时 fail-closed，不放行（RQ-10）
- [ ] D2 的计数键用反查出的 agent_id，不用路径参数（RQ-18）
- [ ] 未认证 / 权限不足的请求不消耗限流计数（RQ-20）
- [ ] `30006` / `10007` / `30001` / `20014` 未被误用为 429（RQ-14）
