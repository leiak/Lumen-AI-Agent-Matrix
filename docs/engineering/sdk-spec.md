# SDK 规范

> AgentVisor 调用方 SDK 的**功能矩阵、幂等/重试/超时/熔断语义、链路注入与异常层级**的统一约定。

**真源状态**：本文档是**SDK 行为语义（幂等、重试、超时、熔断、trace 注入、异常层级）的唯一真源**。错误码本身、分区、HTTP 映射的真源在 `docs/contracts/error-codes.yaml`；统一包络的真源在 `docs/contracts/response-envelope.schema.json`。SDK **不得**在内部重新定义错误码。

## 相关

- [错误码真源](../contracts/error-codes.yaml) —— 全部错误码、`retryable`、`fatal` 标记的唯一真源
- [统一包络 Schema](../contracts/response-envelope.schema.json) —— `code/message/data/trace_id/request_id/timestamp` 6 字段恒定
- [平台 API 契约](../contracts/openapi.yaml) —— SDK 覆盖的接口与认证主体
- [观测性规范](../platform/observability.md) —— `agentvisor.*` 属性字典与指标标签闭集
- [工程规范](./engineering-standards.md) —— 包结构与分层（`packages/sdk-*` 只依赖 `packages/protocol`）
- [测试策略](./testing/test-strategy.md) —— SDK 的覆盖率门槛（≥ 70%）
- [术语表与命名约定](../glossary.md) —— 幂等键与分页约定

---

## 1. 支持的语言与发行物

| 语言                 | 包名                 | 发行物        | 代码生成物                                               |
| -------------------- | -------------------- | ------------- | -------------------------------------------------------- |
| TypeScript / Node.js | `@agentvisor/sdk`    | npm           | `packages/protocol/src/generated/error-codes.ts`         |
| Python               | `visor-sdk`          | PyPI          | `packages/sdk-python/visor_sdk/generated/error_codes.py` |
| Java                 | `com.agentvisor:sdk` | Maven Central | `packages/sdk-java/.../ErrorCode.java`                   |

> **规则 SDK-01**：三个 SDK 的错误码常量**全部由 `docs/contracts/error-codes.yaml` 生成**，禁止手写。生成物随包发布，版本与码表 `version` 字段绑定。
>
> **规则 SDK-02**：三个 SDK 的**行为语义**（重试、超时、熔断、幂等）必须一致；同一场景在三语言下产生的 HTTP 请求序列必须相同。

---

## 2. SDK 功能矩阵

图例：`✅` 完整支持 ｜ `◐` 部分支持（说明列注明限制）｜ `—` 不支持。

| 能力                                | TypeScript | Python | Java | 备注                                         |
| ----------------------------------- | ---------- | ------ | ---- | -------------------------------------------- |
| 同步调用 `invokeAgent`              | ✅         | ✅     | ✅   | 三语言同构                                   |
| 流式调用 `invokeAgentStream`（SSE） | ✅         | ✅     | ✅   | Java 用 `Flow`/`Publisher` 抽象              |
| 异步任务（提交 + 轮询 + 取消）      | ✅         | ✅     | ✅   | SDK 内置轮询器，间隔可配                     |
| 统一包络解析与校验                  | ✅         | ✅     | ✅   | 按 `response-envelope.schema.json`           |
| 幂等键 `Idempotency-Key`            | ✅         | ✅     | ✅   | 自动生成（UUIDv4）或调用方指定               |
| 自动重试（仅 `retryable=true`）     | ✅         | ✅     | ✅   | 语义见 §4                                    |
| 熔断器                              | ✅         | ✅     | ✅   | 语义见 §6                                    |
| 超时（总超时 + 连接超时）           | ✅         | ✅     | ✅   | 语义见 §5                                    |
| W3C `traceparent` 注入              | ✅         | ✅     | ✅   | 语义见 §7                                    |
| OTel span 上报（可选）              | ✅         | ✅     | ✅   | 需接入方注入 OTel SDK                        |
| 心跳上报 `heartbeat`                | ✅         | ✅     | ✅   | 供智能体侧使用                               |
| 状态上报 `reportStatus`             | ✅         | ✅     | ✅   | 供智能体侧使用                               |
| Manifest 校验（本地）               | ✅         | ✅     | ✅   | 按 `agent-manifest.schema.json`              |
| 编排提交 `runOrchestration`         | ✅         | ✅     | ✅   | 仅提交，执行由 Temporal 承载                 |
| 编排执行态查询                      | ✅         | ✅     | ✅   | 只读镜像                                     |
| 凭证管理（列表/轮换/吊销）          | ✅         | ✅     | ✅   | 明文仅在创建/轮换响应返回一次                |
| 错误码常量与异常映射                | ✅         | ✅     | ✅   | 自动生成                                     |
| 指标上报（Prometheus remote-write） | ◐          | ◐      | ◐    | 需调用方自行接入 Prometheus 客户端           |
| mTLS 客户端                         | ◐          | ◐      | ◐    | 依赖底层 HTTP 库的证书配置                   |
| OAuth2 出向                         | ◐          | ◐      | ◐    | 依赖底层 HTTP 库                             |
| 幂等键冲突的自动处理                | —          | —      | —    | `10010` 必须由调用方决策，SDK 不自动换键重试 |

> **规则 SDK-03**：SDK **不实现**注册流程的 Manifest 校验之外的业务规则；平台校验为准（`20001` 等错误码由平台返回）。
>
> **规则 SDK-04**：SDK 不做指标与日志的**上报通道**实现——按 C-57，智能体直连 OTel Collector / Prometheus；SDK 只提供便捷封装。

---

## 3. 幂等语义

### 3.1 通用规则

| 规则       | 说明                                                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **SDK-10** | 幂等键通过请求头 `Idempotency-Key` 传递，长度 **≤ 128 字符**                                                                                |
| **SDK-11** | 同 key + **同 body** → 返回首次结果（HTTP 200），SDK 不视为错误                                                                             |
| **SDK-12** | 同 key + **不同 body** → `10010 IDEMPOTENCY_KEY_CONFLICT`（HTTP 409），SDK **不自动重试**（`retryable=false`）                              |
| **SDK-13** | 未提供 key 时，SDK 对**写操作**自动生成（UUIDv4）；调用方显式提供的 key 永不被 SDK 覆盖                                                     |
| **SDK-14** | 注册接口的幂等按 `manifest_hash` 裁决：同 agent + 同 version + 同 hash → HTTP 200 且 `data.idempotent=true`；同 version 不同 hash → `20002` |
| **SDK-15** | 自动重试**必须**复用同一个幂等键，绝不重新生成                                                                                              |

### 3.2 TypeScript 示例

```typescript
import { VisorClient, VisorRegistrationError } from "@agentvisor/sdk";

// 自动生成幂等键（写操作）
const client = new VisorClient({ baseUrl: "https://api.agentvisor.dev" });

// 显式指定幂等键（重放同一请求时必须复用）
const result = await client.agents.register(
  { projectId: "prj_P55QGHHZHXQEWB8M5NDMZNRRF3", manifest },
  { idempotencyKey: "register-review-agent-1.0.0" },
);

if (result.idempotent) {
  // 幂等命中：未创建新资源
  console.log("复用既有版本", result.versionId);
}
```

### 3.3 Python 示例

```python
from visor_sdk import VisorClient

client = VisorClient(base_url="https://api.agentvisor.dev")

result = client.agents.register(
    project_id="prj_P55QGHHZHXQEWB8M5NDMZNRRF3",
    manifest=manifest,
    idempotency_key="register-review-agent-1.0.0",
)
print(result.agent_id, result.version_id, result.idempotent)
```

---

## 4. 重试语义

### 4.1 允许自动重试的前提（**两个条件同时满足**）

1. 错误码的 `retryable` 为 `true`；
2. 请求**幂等**：只读方法（GET/HEAD），或写方法且携带 `Idempotency-Key`。

> **规则 SDK-20**：`retryable=false` 的码**一律不自动重试**。这包括但不限于：`10001` `10007` `10010` `20001` `20002` `20005` `20010` `30003` `30007` `30008` `30009` `30010` `30011` `30013` `30014` `30015` `40001` `40002` `40003` `40004` `40005` `40007` `40008` `40009` `40010` `40011` `50006`。
>
> **规则 SDK-21**：**非幂等的写请求**（未带 `Idempotency-Key`）遇到 `retryable=true` 的错误时，SDK **不得**自动重试，只能把异常抛给调用方，由调用方决定。

### 4.2 允许自动重试的错误码全集（16 个）

| 分区         | 码      | 常量                     | 典型场景                                 |
| ------------ | ------- | ------------------------ | ---------------------------------------- |
| common       | `10006` | `RATE_LIMITED`           | 短窗口速率超限（必须尊重 `Retry-After`） |
| registration | `20008` | `HEALTH_CHECK_FAILED`    | 注册时健康探测失败                       |
| runtime      | `30001` | `AGENT_OFFLINE`          | 智能体离线                               |
| runtime      | `30002` | `AGENT_TIMEOUT`          | 调用超时                                 |
| runtime      | `30004` | `ADAPTER_ERROR`          | 适配器转换失败                           |
| runtime      | `30005` | `AGENT_BAD_RESPONSE`     | 智能体返回非法包络                       |
| runtime      | `30006` | `AGENT_OVERLOADED`       | 并发超限                                 |
| security     | `40006` | `TOKEN_EXPIRED`          | JWT 过期（先刷新令牌再重试一次）         |
| platform     | `50001` | `INTERNAL_ERROR`         | 平台内部异常                             |
| platform     | `50002` | `DEPENDENCY_UNAVAILABLE` | 依赖不可用                               |
| platform     | `50003` | `DEPENDENCY_TIMEOUT`     | 依赖超时                                 |
| platform     | `50004` | `DB_ERROR`               | 数据库错误                               |
| platform     | `50005` | `MQ_UNAVAILABLE`         | 事件总线不可用                           |
| platform     | `50007` | `SECRET_UNAVAILABLE`     | 密钥服务不可用                           |
| platform     | `50008` | `TEMPORAL_UNAVAILABLE`   | 编排引擎不可用                           |
| platform     | `50009` | `STORAGE_ERROR`          | 对象存储错误                             |

> **规则 SDK-22**：`40006 TOKEN_EXPIRED` 的重试**必须**先刷新令牌，且**只重试一次**；再次失败则抛异常。
>
> **规则 SDK-23**：`30002 AGENT_TIMEOUT` 的重试只对**只读语义**或带幂等键的写请求生效；智能体侧可能已执行成功，重试依赖幂等键去重。

### 4.3 退避参数

| 参数                   | 默认值               | 说明                                                            |
| ---------------------- | -------------------- | --------------------------------------------------------------- |
| `maxAttempts`          | `3`                  | 总尝试次数（含首次）                                            |
| `initialBackoffMs`     | `200`                | 首次退避基数                                                    |
| `backoffMultiplier`    | `2.0`                | 指数底数                                                        |
| `maxBackoffMs`         | `5000`               | 单次退避上限                                                    |
| `jitter`               | `full`               | 全抖动：`sleep = random(0, min(maxBackoff, initial * 2^(n-1)))` |
| `respectRetryAfter`    | `true`               | 收到 `Retry-After` 时以其为准（不小于随机抖动值）               |
| `retryableStatusCodes` | `429, 502, 503, 504` | 传输层判定，仅在**解析不出业务码**时兜底                        |

```typescript
// TypeScript：重试判定（示意实现契约）
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function withRetry<T>(
  op: () => Promise<T>,
  opts: {
    maxAttempts: number;
    idempotent: boolean;
  },
): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await op();
    } catch (err) {
      attempt += 1;
      const e = err as VisorError;
      const mayRetry = e.retryable === true && opts.idempotent && attempt < opts.maxAttempts;
      if (!mayRetry) throw err;
      const ceiling = Math.min(5000, 200 * Math.pow(2, attempt - 1));
      const delay = e.retryAfterMs ?? Math.floor(Math.random() * ceiling);
      await sleep(delay);
    }
  }
}
```

---

## 5. 超时语义

### 5.1 三层超时

| 超时               | 默认值                                | 覆盖方式                          | 说明                                                                    |
| ------------------ | ------------------------------------- | --------------------------------- | ----------------------------------------------------------------------- |
| 连接超时           | `10000ms`                             | 客户端配置                        | 建立 TCP/TLS 连接的最长时间                                             |
| 总超时（单次请求） | `30000ms`                             | 客户端配置 / `options.timeout_ms` | 覆盖整个请求（含流式读取）                                              |
| 平台侧智能体超时   | 由 Manifest `runtime.timeout_ms` 决定 | Manifest                          | 平台实际超时取 `min(manifest.timeout_ms, options.timeout_ms, 部署配置)` |

> **规则 SDK-30**：`options.timeout_ms` 取值范围 **100 ~ 600000**（与 Manifest schema 一致）；越界由平台返回 `10001`，SDK 在本地先做一次校验以快速失败。
>
> **规则 SDK-31**：SDK 的总超时**必须** ≥ 连接超时，否则请求在建立连接前就被取消。
>
> **规则 SDK-32**：超时被 SDK 自身（而非平台）触发时，抛出 `VisorTimeoutError`（**无业务码**）；平台返回的 `30002 AGENT_TIMEOUT` 抛出 `VisorRuntimeError`（带码 `30002`）。二者必须可区分。

---

## 6. 熔断语义

熔断器是**客户端侧**保护，作用于"某一个 agent"维度。

### 6.1 状态机

```text
        失败率 ≥ 阈值
  closed ─────────────▶ open
    ▲                    │
    │  冷却期结束          │  连续成功 ≥ 半开成功数
    │                    ▼
    └────────────── half_open ──▶ closed
```

### 6.2 参数

| 参数                   | 默认值  | 说明                                |
| ---------------------- | ------- | ----------------------------------- |
| `failureRateThreshold` | `0.5`   | 滑动窗口内失败率阈值                |
| `minimumCalls`         | `20`    | 窗口内最少调用数，低于此值不判定    |
| `rollingWindowMs`      | `30000` | 滑动窗口长度                        |
| `openDurationMs`       | `30000` | open 状态的冷却时长                 |
| `halfOpenSuccesses`    | `3`     | 半开状态下连续成功多少次回到 closed |
| `halfOpenMaxCalls`     | `5`     | 半开状态下最多允许的调用数          |

### 6.3 触发计数的错误

计入失败：网络错误、`VisorTimeoutError`、`30001`、`30002`、`30004`、`30005`、`30006`、`50002`、`50003`、`50009`。

**不**计入失败：`10001`、`10010`、`20001`、`20002`、`30013`、`30014`、`30015`、`40001`~`40005`、`40007`——这些是**调用方或契约问题**，重试无意义。

> **规则 SDK-40**：熔断打开时，SDK **快速失败**，抛出 `VisorCircuitOpenError`（**无业务码**，带 `code = null`），并设置 `Retry-After` 等价的 `retryAfterMs` = `openDurationMs`。
>
> **规则 SDK-41**：熔断器**默认关闭**（`enabled=false`），需调用方显式开启。默认超时与默认重试是开启的，熔断不是。
>
> **规则 SDK-42**：熔断器状态**不跨进程持久化**，也不跨 agent 共享。

---

## 7. 链路注入（trace）

### 7.1 权威规则

| 规则       | 说明                                                                              |
| ---------- | --------------------------------------------------------------------------------- |
| **SDK-50** | W3C `traceparent` 是链路传播的**唯一权威**（C-09）。SDK 只生成/传播 `traceparent` |
| **SDK-51** | SDK **不生成**平台 `trace_id`（`tr_<ULID26>`），那是平台生成并在响应中返回的      |
| **SDK-52** | `X-Platform-Trace-Id` 是**镜像头**，SDK **不得**据此做链路判断                    |
| **SDK-53** | 平台在响应头固定返回 `X-Trace-Id` 与 `X-Request-Id`，SDK 解析后挂在响应对象上     |

### 7.2 `traceparent` 格式

```text
00-<32 hex trace-id>-<16 hex span-id>-<2 hex flags>
```

```typescript
import { randomBytes } from "node:crypto";

function newTraceparent(): string {
  const traceId = randomBytes(16).toString("hex");
  const spanId = randomBytes(8).toString("hex");
  return `00-${traceId}-${spanId}-01`;
}
```

> **规则 SDK-54**：SDK 若已接入 OpenTelemetry，则**直接复用**当前活动 span 的 context 生成 `traceparent`，不得另造一条链路。
>
> **规则 SDK-55**：SDK 为每次调用创建的 span 名为 `<METHOD> <path template>`，例如 `POST /v1/projects/{project_id}/agents/{agent_id}/invoke`；**不得**把真实 ID 写进 span 名。
>
> **规则 SDK-56**：span 属性使用 `platform/observability.md` §5 的字典（`agentvisor.tenant_id` / `agentvisor.agent_id` / `agentvisor.capability` / `agentvisor.result` / `agentvisor.biz_code` 等），**不得**使用高基数属性作为指标标签。

---

## 8. 异常层级

### 8.1 分区映射（唯一真源在 `error-codes.yaml`）

SDK 的异常类按**错误码分区**划分，一一对应，不允许一个码映射到多个异常类。

| 分区             | 码段    | TypeScript                | Python                    | Java                          |
| ---------------- | ------- | ------------------------- | ------------------------- | ----------------------------- |
| success          | `0`     | 不抛异常                  | —                         | —                             |
| common           | `1xxxx` | `VisorCommonError`        | `VisorCommonError`        | `VisorCommonException`        |
| registration     | `2xxxx` | `VisorRegistrationError`  | `VisorRegistrationError`  | `VisorRegistrationException`  |
| runtime          | `3xxxx` | `VisorRuntimeError`       | `VisorRuntimeError`       | `VisorRuntimeException`       |
| security         | `4xxxx` | `VisorSecurityError`      | `VisorSecurityError`      | `VisorSecurityException`      |
| platform         | `5xxxx` | `VisorPlatformError`      | `VisorPlatformError`      | `VisorPlatformException`      |
| 无码（传输层）   | —       | `VisorTransportError`     | `VisorTransportError`     | `VisorTransportException`     |
| 无码（SDK 超时） | —       | `VisorTimeoutError`       | `VisorTimeoutError`       | `VisorTimeoutException`       |
| 无码（熔断打开） | —       | `VisorCircuitOpenError`   | `VisorCircuitOpenError`   | `VisorCircuitOpenException`   |
| 无码（配置错误） | —       | `VisorConfigurationError` | `VisorConfigurationError` | `VisorConfigurationException` |

### 8.2 基类字段

| 字段           | 类型             | 说明                                                       |
| -------------- | ---------------- | ---------------------------------------------------------- |
| `code`         | `number \| null` | 业务错误码；无码错误为 `null`                              |
| `const`        | `string \| null` | 常量名，如 `AGENT_TIMEOUT`                                 |
| `httpStatus`   | `number \| null` | 平台返回的 HTTP 状态                                       |
| `message`      | `string`         | 平台返回的 `message`（英文短描述，**勿依赖其做逻辑判断**） |
| `details`      | `object \| null` | 平台返回的 `details`，结构由对应码定义                     |
| `retryable`    | `boolean`        | 来自码表的 `retryable` 标记                                |
| `fatal`        | `boolean`        | 来自码表的 `fatal` 标记（编排节点遇 fatal 默认失败并补偿） |
| `requestId`    | `string \| null` | 平台 `request_id`，排障用                                  |
| `traceId`      | `string \| null` | 平台 `trace_id`（`tr_<ULID26>`），排障用                   |
| `retryAfterMs` | `number \| null` | 来自 `Retry-After` 头                                      |

### 8.3 判别方式

> **规则 SDK-60**：业务分支**只依据 `code`**，不得依据 `message` 文本或 HTTP 状态做判断（`code → HTTP` 是函数，反之不成立）。
>
> **规则 SDK-61**：`message` 是英文短描述，可由前端 i18n 映射为中文；SDK 不得基于 `message` 做本地化。

```typescript
import {
  VisorCommonError,
  VisorRuntimeError,
  VisorSecurityError,
  VisorPlatformError,
  VisorRegistrationError,
  ErrorCode,
} from "@agentvisor/sdk";

try {
  await client.agents.invoke({ projectId, agentId, capability: "review_contract", input });
} catch (err) {
  if (err instanceof VisorRuntimeError && err.code === ErrorCode.AGENT_TIMEOUT) {
    // 30002
  } else if (err instanceof VisorSecurityError && err.code === ErrorCode.QUOTA_EXCEEDED) {
    // 40007
  } else if (err instanceof VisorPlatformError && err.retryable) {
    // 5xxxx 且 retryable=true，可交给 SDK 的重试策略
  }
}
```

### 8.4 `fatal` 语义

`fatal=true` 的码在编排节点中默认导致该节点失败并触发补偿。SDK 在同步调用场景**不**自动中止流程，只把 `fatal` 暴露给调用方。

`fatal=true` 的码全集：`20010`、`20014`、`30003`、`30007`、`30008`、`30009`、`30010`、`30011`、`30013`、`30014`、`30015`、`40001`、`40002`、`40003`、`40004`、`40005`、`40006`、`40007`、`40008`、`40009`、`40010`、`40011`、`50001`、`50002`、`50003`、`50004`、`50005`、`50006`、`50007`、`50008`、`50009`。

---

## 9. 配置项

SDK 客户端构造参数：

| 参数                     | 类型     | 默认值  | 说明                                     |
| ------------------------ | -------- | ------- | ---------------------------------------- |
| `baseUrl`                | string   | —       | **必填**，平台根地址                     |
| `tenantId`               | string   | —       | 多租户场景**必填**，用于日志与 span 属性 |
| `token`                  | string   | —       | OIDC JWT（User 主体）                    |
| `agentKey`               | string   | —       | `X-Agent-Key`（Agent 主体）              |
| `timeoutMs`              | int      | `30000` | 总超时                                   |
| `connectTimeoutMs`       | int      | `10000` | 连接超时                                 |
| `maxAttempts`            | int      | `3`     | 总尝试次数                               |
| `retryEnabled`           | bool     | `true`  | 是否自动重试                             |
| `circuitBreaker.enabled` | bool     | `false` | 是否启用熔断                             |
| `idempotencyKeyFactory`  | function | UUIDv4  | 幂等键生成器                             |
| `otel`                   | object   | —       | OpenTelemetry 实例（可选）               |

> **规则 SDK-70**：SDK **不**读取平台的环境变量；平台配置的真源是 `docs/operations/config-env.md`，那是**服务端**配置。

---

## 10. SDK 自身的质量门槛

| 门槛             | 值                                            | 对应                                                    |
| ---------------- | --------------------------------------------- | ------------------------------------------------------- |
| 行覆盖率         | ≥ 70%                                         | [工程规范 §5](./engineering-standards.md)               |
| 分支覆盖率       | ≥ 60%                                         | 同上                                                    |
| 三语言行为一致性 | 同一场景的 HTTP 请求序列必须一致              | 由契约测试保证                                          |
| 错误码常量完整性 | 与 `error-codes.yaml` **零差异**              | `python docs/contracts/verify-contracts.py --samples`   |
| 生成物一致性     | `packages/protocol/src/generated/` 与真源一致 | `python docs/contracts/sync-openapi-schemas.py --check` |
