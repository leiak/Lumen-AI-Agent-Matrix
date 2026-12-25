# 适配运行时内部 RPC 契约

> 平台内部服务与**适配器宿主**之间的通道：平台怎么把一次"适配调用"交给宿主，宿主怎么把归一化后的结果交回来。

**真源状态**：本文档是**内部 RPC** 契约的唯一真源。
端点**不进入** [openapi.yaml](./openapi.yaml)（C-59 / [ADR-0014](../adr/0014-platform-is-not-an-agent.md)）——
它不是对外契约的一部分，契约消费者（SDK 生成、对外契约测试）不覆盖它。
适配行为本身（Profile 能力、错误翻译、事件重排）以 [adapter-contract.md](./adapter-contract.md) 为准；
本文件只约束"平台 ↔ 宿主"这一段。

## 相关

- [适配器接入契约](./adapter-contract.md) —— Profile、错误翻译、能力闸门、超时与取消
- [统一响应包络](./response-envelope.md) —— 包络恒定 6 字段
- [流式与异步契约](./stream-async.md) —— SSE 事件类型与 `seq` 规则
- [错误码](./error-codes.md) —— 码分区与 `code → HTTP` 映射
- [ADR-0019](../adr/0019-adapter-host-process-and-internal-rpc.md) —— 为什么宿主是独立进程
- [冲突台账](../conflict-ledger.md) C-59 / C-133

---

## 1. 边界

| 项               | 约定                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------ |
| 谁调谁           | 平台内部服务（`apps/api`、`apps/worker-task`）→ 适配器宿主（`apps/adapter-runtime`） |
| 认证             | `Authorization: Bearer ${AUTH_INTERNAL_TOKEN}`（不透明令牌）                         |
| 是否进 OpenAPI   | **否**（C-59）                                                                       |
| 错误码空间       | **与对外契约同一份**（`error-codes.yaml`）                                           |
| 是否写数据库     | **否**。宿主不碰 PostgreSQL；`call_records` 只由 `apps/api` 写（ADR-0019 §五）       |
| 是否产生业务标识 | **否**。宿主不产生 `agt_` / `call_` / `tsk_` 标识                                    |
| 调用作用域       | 由平台侧随请求带过来（`scope`，§3.4）；宿主**不查库**、不反查租户                    |

**为什么错误码沿用同一份空间**：内部 RPC 也是"平台侧"的东西。"平台侧失败必有非 2xx、`code → HTTP` 是函数"（ADR-0008）的价值恰恰在于**全域唯一**——另开一套内部码，等于让同一个故障在两套码表里有两个编号，排障时必须先判断"这是哪一侧的码"。

---

## 2. 端点

| 方法   | 路径                                         | 形态           | 认证     |
| ------ | -------------------------------------------- | -------------- | -------- |
| `POST` | `/internal/adapter-runtime/v1/invoke`        | JSON → JSON    | internal |
| `POST` | `/internal/adapter-runtime/v1/invoke/stream` | JSON → SSE     | internal |
| `GET`  | `/healthz`                                   | JSON（无鉴权） | —        |
| `GET`  | `/readyz`                                    | JSON（无鉴权） | —        |

`/healthz` 与 `/readyz` 与其它 app 同形，便于部署探针统一。它们**不鉴权**——探针不持有内部令牌。

**路径前缀为什么带 `internal`**：它让"这条端点不对外"在**路径上**就能看出来，而不是只写在文档里。
误把宿主暴露到公网时，网关侧的路径规则能一眼把它挑出来。

---

## 3. 请求体

两个端点共用同一份请求体（流式端点额外要求 `options.stream = true`）。

```jsonc
{
  "adapter": "legacy-rest", // Profile 标识（= Manifest runtime.adapter）
  "version": "1.0.0", // 可选：指定 Profile 版本；缺省取最高版本
  "capability": "review_contract", // 能力名
  "input": { "document_id": "doc_1" }, // 业务入参
  "options": {
    "stream": false, // 是否流式
    "async": false, // 是否异步任务
    "timeout_ms": 30000, // **平台侧算好的生效超时**（毫秒）；宿主直接采用，见 §7
  },
  "runtime": {
    "protocol": "https", // 上游协议
    "base_url": "https://upstream.example.com",
    "invoke_path": "/invoke",
    "health_path": "/healthz",
    "streaming": false, // Manifest runtime.streaming
    "async_task": false, // Manifest runtime.async_task
    "timeout_ms": 30000, // Manifest runtime.timeout_ms
  },
  "adapter_config": {
    // 可选：这条部署的私有配置（Profile 私有 schema）
    "routes": [{ "capability": "review_contract", "path": "/review" }],
  },
  "credential": {
    // 可选：**已解析**的出向凭证（由 api 侧解析）
    "type": "api_key",
    "header": "X-Api-Key", // 可选：自定义请求头名
    "value": "sk-****", // 明文
  },
  "scope": {
    // 必填：调用作用域（宿主不查库，只能由平台侧带过来，见 §3.4）
    "tenant_id": "tnt_01HZY3K9MNPQRSTVWXYZ01234AB",
    "project_id": "prj_01HZY3K9MNPQRSTVWXYZ01234AB",
    "environment": "dev", // 环境名（非 id）
    "agent_name": "reviewer", // 智能体名
    "agent_version": "1.0.0", // 智能体版本（SemVer）
  },
  "trace": {
    "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
    "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
    "traceparent": "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
  },
  "cancel_key": "call_01HZY3K9MNPQRSTVWXYZ01234AB", // 可选：取消关联键
}
```

### 3.1 字段语义

| 字段             | 必填 | 语义与来源                                                                                     |
| ---------------- | ---- | ---------------------------------------------------------------------------------------------- |
| `adapter`        | 是   | Profile 标识（Manifest `runtime.adapter`）。**未注册 → `20015`**                               |
| `version`        | 否   | Profile 版本；缺省取注册表里版本号最高的那个                                                   |
| `capability`     | 是   | 能力名；参与能力闸门判定                                                                       |
| `input`          | 是   | 业务入参；原样透传给 Profile 的字段映射                                                        |
| `options`        | 是   | `stream` / `async` / `timeout_ms`；`timeout_ms` 是**平台侧算好的生效超时**，宿主直接采用（§7） |
| `runtime`        | 是   | Manifest `runtime` 段的快照——宿主**不做** Manifest 校验，它只按这份快照出站                    |
| `adapter_config` | 否   | 部署级私有配置；Profile 私有 schema 的形状由 Profile 自己定义                                  |
| `credential`     | 否   | **已解析**的出向凭证（api 侧解析，见 §5）                                                      |
| `scope`          | 是   | 调用作用域：租户 / 项目 / 环境 / 智能体身份。**缺任一字段 → `10001`**（§3.4）                  |
| `trace`          | 是   | 链路标识；宿主原样带到上游，`traceparent` 是唯一权威                                           |
| `cancel_key`     | 否   | 取消关联键（流式 = `call_id`，异步 = `task_id`）                                               |

### 3.2 为什么 `runtime` 由平台侧传入

Manifest 的**校验**是平台的事（注册期）；宿主只负责"按这份已校验的快照出站"。
把 Manifest 整体传给宿主，等于让宿主也去理解 Manifest——那会让"Manifest 语义"有两份实现。

**为什么 `adapter_config` 也由平台侧传入**：`adapter_config` 是**部署级**的（这条部署怎么接上游），
与 Profile（代码）是两回事。同一个 `legacy-rest` Profile 服务多条部署，配置逐部署不同。

### 3.3 为什么 `credential` 传的是**已解析**的材料

凭证解析只有**一份**正确实现（`packages/agent-runtime` 的 `OutboundCredentialResolver` + 信封解封）。
若宿主自解析，就要再拉 KMS + PostgreSQL 两套依赖，且"凭证失效时该在哪一侧记日志"会分裂成两种口径——
而这两种口径的差异**不会编译报错**。

代价与前提见 [ADR-0019 §三](../adr/0019-adapter-host-process-and-internal-rpc.md)。

### 3.4 为什么 `scope` 必填

`scope` 携带**这次调用属于谁**：租户、项目、环境、智能体名与版本。

| 谁需要它 | 用来做什么                                                                                     |
| -------- | ---------------------------------------------------------------------------------------------- |
| 宿主     | 填 `packages/adapter-sdk` 的 `AdapterContext`——那五个字段是**必填**，缺一个 Profile 就没法出站 |
| 上游     | 存量系统的私有协议常要求在请求头里带租户 / 项目路由信息，`scope` 是那份材料的唯一来源          |
| 平台     | 归一化响应与写 `call_records` 时校验租户一致性（`scope` 与请求上下文对不上就是 bug）           |

**为什么不能省**：宿主**不碰数据库**（§1），它没有能力自己反查"这条部署属于哪个租户"——那需要租户目录与 RLS 上下文。
所以这份材料**只能**由平台侧带过去；**缺 `scope` 或缺其中任一字段一律 `10001 INVALID_PARAM`**，
宿主**不猜**——猜出来的租户比没有租户更危险。

裁决见 [ADR-0019 §五](../adr/0019-adapter-host-process-and-internal-rpc.md)。

---

## 4. 响应

### 4.1 `invoke`（同步）

**成功**：`HTTP 200` + 6 项包络，`data` 为归一化后的业务结果。

```jsonc
{
  "code": 0,
  "message": "success",
  "data": { "summary": "审阅通过" },
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-25T08:00:00.000Z",
}
```

**失败**：**非 2xx** + 6 项包络，`data` 恒为 `null`，`details` 带结构化上下文。

```jsonc
{
  "code": 30004,
  "message": "adapter error",
  "data": null,
  "trace_id": "tr_01HZY3K9MNPQRSTVWXYZ01234AB",
  "request_id": "req_01HZY3K9MNPQRSTVWXYZ01234AB",
  "timestamp": "2026-12-25T08:00:00.000Z",
  "details": { "adapter_type": "legacy-rest", "reason": "upstream returned 502" },
}
```

`details` 的字段集合沿用 [adapter-contract.md §6.2](./adapter-contract.md) 的映射表——宿主**不新增** `details` 键。

### 4.2 `invoke/stream`（流式）

`HTTP 200` + `Content-Type: text/event-stream`，事件序列与 [stream-async.md §3](./stream-async.md) **完全一致**：

```text
event: start
data: {"trace_id":"tr_01HZY3K9MNPQRSTVWXYZ01234AB","span_id":"sp_01HZY3K9MNPQRSTVWXYZ01234AB","capability":"review_contract"}
event: delta
data: {"trace_id":"tr_01HZY3K9MNPQRSTVWXYZ01234AB","span_id":"sp_01HZY3K9MNPQRSTVWXYZ01234AB","seq":1,"content":"审阅结果：条款 3 与条款 7 存在冲突。"}
event: end
data: {"trace_id":"tr_01HZY3K9MNPQRSTVWXYZ01234AB","span_id":"sp_01HZY3K9MNPQRSTVWXYZ01234AB","finish_reason":"stop"}
```

`seq` 从 1 开始严格递增（stream-async §4）。流以 `end` 或 `error` 收尾。

---

## 5. 认证

| 项               | 约定                                                                   |
| ---------------- | ---------------------------------------------------------------------- |
| 头               | `Authorization: Bearer ${AUTH_INTERNAL_TOKEN}`                         |
| 令牌来源         | 密钥服务（`docs/operations/config-env.md` §`AUTH_INTERNAL_TOKEN`）     |
| 缺失 / 不匹配    | `HTTP 401` + 包络 `40002 UNAUTHENTICATED`                              |
| 令牌是否可轮换   | 是。轮换期需要**新旧两个令牌同时有效**，否则轮换瞬间在途调用全部 401   |
| 令牌是否对外暴露 | **否**（ADR-0014）。它不出现在 `openapi.yaml` 任何端点的 `security` 中 |

令牌是**不透明**的：宿主只做**逐字比对**，不解析、不解释、不从中提取任何信息。

---

## 6. 错误口径

| 情形                                | 码                                | HTTP | 出现在                             |
| ----------------------------------- | --------------------------------- | ---- | ---------------------------------- |
| 内部令牌缺失 / 不匹配               | `40002 UNAUTHENTICATED`           | 401  | 两个端点                           |
| 请求体不是合法 JSON                 | `10002 INVALID_JSON`              | 400  | 两个端点                           |
| 请求体缺必填字段                    | `10001 INVALID_PARAM`             | 400  | 两个端点                           |
| `PLATFORM_FEATURES_ADAPTER = false` | `20015 CONTRACT_MODE_UNSUPPORTED` | 400  | 两个端点                           |
| Profile 未注册 / 版本不匹配         | `20015 CONTRACT_MODE_UNSUPPORTED` | 400  | 两个端点                           |
| Profile 不支持流式                  | `30007 STREAM_UNSUPPORTED`        | 400  | 流内 `error` 事件                  |
| Profile 不支持异步                  | `30008 ASYNC_UNSUPPORTED`         | 400  | 流内 `error` 事件                  |
| 上游私有错误 / 协议转换失败         | `30004 ADAPTER_ERROR`             | 502  | 同步端点非 2xx / 流内 `error` 事件 |
| 上游响应不是合法 JSON               | `30005 AGENT_BAD_RESPONSE`        | 502  | 同上                               |
| 上游鉴权被拒                        | `20003 CREDENTIAL_INVALID`        | 401  | 同上                               |
| 超过生效超时                        | `30002 AGENT_TIMEOUT`             | 504  | 同上                               |
| 上游不可达                          | `50002 DEPENDENCY_UNAVAILABLE`    | 503  | 同上                               |
| 宿主自身异常                        | `50001 INTERNAL_ERROR`            | 500  | 两个端点                           |

### 6.1 **流没能建立** 与 **流内失败** 的分界

这是本契约最容易被实现歪的一处，因此单列：

| 类别           | 判定                                               | 形态                                 |
| -------------- | -------------------------------------------------- | ------------------------------------ |
| **流没能建立** | 令牌无效、请求体非法、Profile 未注册、能力开关关闭 | **非 2xx** + 包络                    |
| **流内失败**   | 能力闸门不通过、上游失败、超时、取消               | `HTTP 200` + SSE 以 `error` 事件收尾 |

**为什么流内失败不用非 2xx**：SSE 的响应头一旦发出就改不了了——那时 HTTP 状态已经是 200。
若把流内失败也编码成 HTTP 状态，就只能"先缓冲整条流再决定状态码"，那会毁掉流式的意义
（流式存在的理由就是**边产边给**）。所以流内失败走 `error` 事件，与 [stream-async.md §3](./stream-async.md) 一致。

### 6.2 取消与超时的收尾不同

- **超时** → `error(30002 AGENT_TIMEOUT)`（adapter-contract §7.2）；
- **取消** → 直接 `end`（adapter-contract §7.3：取消不是错误）。

取消的典型来源是调用方断开连接——连接已经不存在，没有人会读到这条 `end`。

---

## 7. 超时

### 7.1 口径不变，但**只算一次**

生效超时的**口径**不变（adapter-contract §7.2）：`min(manifest.timeout_ms, options.timeout_ms, deployment_timeout_ms)`，再夹取到 `[100, 600000]`。

**变的是"谁算"**：`options.timeout_ms` 是**平台侧算好的生效超时**，宿主**直接采用**——它**不再**与 `runtime.timeout_ms` 取 min。

```text
平台侧：effective_timeout = effectiveCallTimeoutMs(manifest, options, deployment)  // 夹取到 [100, 600000]
平台侧：options.timeout_ms = effective_timeout                                      // 写进请求体
宿主侧：直接采用 options.timeout_ms                                                 // 不再取 min、不再夹取
```

`deployment_timeout_ms` 由**平台侧**从 `agent_deployments.config.timeout_ms` 读出，参与上面那个 min；
`runtime.timeout_ms` 只是 Manifest 的**原始快照**——它已经参与过那个 min。再取一次 min **通常**是幂等的，
但平台侧还做了**夹取**，夹取之后两者就**不再相等**：Manifest 写 `timeout_ms = 50` 时平台侧夹到下界 100，
宿主若再取 min 会得到 50，**比平台的口径更严**——症状是"平台还在等，宿主先超时了"。

裁决与理由见 [ADR-0019 §七](../adr/0019-adapter-host-process-and-internal-rpc.md)。

**宿主的兜底**：`options.timeout_ms` **缺失**时回退到 `runtime.timeout_ms`（绕过平台的直连才会出现的形态，
不在本契约的保证范围内）。除这个兜底外，宿主**不**重新取 min、**不**二次夹取。

### 7.2 计时起点与平台侧宽限

**计时起点**：宿主收到请求的时刻；含凭证注入、建连、首字节。

**平台侧的宽限**：平台的 HTTP 截止时间 = 生效超时 **+ 1 秒宽限**。平台要**略晚**于宿主放弃——
否则两边同时到点时平台先超时，宿主那份 `30002 AGENT_TIMEOUT` 就永远传不回来，
调用方看到的是"平台超时"而不是"上游超时"。

**宿主不可达**（平台侧 → 宿主的网络故障）不属于本契约的错误码——那是**平台侧**的传输层故障，
落到 `50002 DEPENDENCY_UNAVAILABLE`（由 `apps/api` 与 `apps/worker-task` 的客户端负责）。

---

## 8. 健康与就绪

| 端点       | 语义                                             | 失败时的 HTTP |
| ---------- | ------------------------------------------------ | ------------- |
| `/healthz` | 进程活着（事件循环没卡住）                       | 200           |
| `/readyz`  | **能服务调用**（Profile 已装载、能力开关已判定） | 503           |

`/readyz` 返回 `503` 的两种情形：

| 情形                                | 原因                                           |
| ----------------------------------- | ---------------------------------------------- |
| `PLATFORM_FEATURES_ADAPTER = false` | 平台主动关停适配能力——**这是正常的**，不是故障 |
| 参考 Profile 装载失败               | 装配期出错，宿主无法服务任何调用               |

第一种情形下宿主**仍然健康**（`/healthz` 200）——它只是**不服务**。把"主动关停"报成"不健康"会让运维把
一次正常的开关操作当成事故处理。

---

## 9. 契约测试落点

本契约的形状与错误口径由下列用例守住（编号见 [../engineering/testing/contract-testing.md](../engineering/testing/contract-testing.md)）：

### 9.1 宿主端点表面

落点：`apps/adapter-runtime/test/internal-rpc.contract.test.ts`。

| 用例                | 覆盖点                                                         |
| ------------------- | -------------------------------------------------------------- |
| `TC-ADAPTER-RPC-1`  | 令牌缺失 / 不匹配 → `401` + `40002`                            |
| `TC-ADAPTER-RPC-2`  | Profile 未注册 → `20015`（非 2xx）                             |
| `TC-ADAPTER-RPC-3`  | 同步端点成功 → `200` + 恒定 6 字段包络                         |
| `TC-ADAPTER-RPC-4`  | 失败必有非 2xx + `data` 恒为 `null`                            |
| `TC-ADAPTER-RPC-5`  | 请求体不是合法 JSON → `400` + `10002`                          |
| `TC-ADAPTER-RPC-6`  | 流式端点：事件序列 `start → delta* → end`，`seq` 从 1 严格递增 |
| `TC-ADAPTER-RPC-7`  | 流没能建立 → 非 2xx + 包络（`options.stream` 必须为 `true`）   |
| `TC-ADAPTER-RPC-8`  | `/healthz` `200`；`/readyz` 在能力开关**开启**时 `200`         |
| `TC-ADAPTER-RPC-9`  | 凭证明文**不进**响应体与 `details`（ES-61）                    |
| `TC-ADAPTER-RPC-10` | 能力开关关闭 → 调用一律 `20015`（ADR-0019 §四）                |
| `TC-ADAPTER-RPC-11` | 能力开关关闭 → `/healthz` 仍 `200`，`/readyz` `503`（§8）      |

### 9.2 配套系列

| 系列                                                                   | 落点                                                                                | 覆盖点                                                                                                                      |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `TC-ADAPTER-REQ-1~18`                                                  | `apps/adapter-runtime/test/adapter-host.request.test.ts`                            | 请求体逐字段校验：`scope` 必填、枚举越界、`10001` 的 `details` 只回显**字段路径**不回显收到的值                             |
| `TC-ADAPTER-HOST-1~16`                                                 | `apps/adapter-runtime/test/adapter-host.service.test.ts`                            | 宿主就绪判定、同步调用、流内失败与断流收尾                                                                                  |
| `TC-ADAPTER-AUTH-1~11`                                                 | `apps/adapter-runtime/test/internal-token.guard.test.ts`                            | 内部令牌守卫：scheme / 头名大小写不敏感、令牌**逐字**比对、"没带"与"带错"对外同口径                                         |
| `TC-ADAPTER-FILTER-1~17`                                               | `apps/adapter-runtime/test/platform-exception.filter.test.ts`                       | 统一异常过滤器：分类与脱敏（`code → HTTP` 是函数、敏感键整体删除、未知异常只进日志）                                        |
| `TC-ADAPTER-ASM-1~6`                                                   | `apps/adapter-runtime/test/adapter-host.assembly.test.ts`                           | 装配层：装载失败不让宿主起不来，失败被记进 `loadErrors`                                                                     |
| `TC-ADAPTER-MOD-1~8`                                                   | `apps/adapter-runtime/test/app.module.test.ts`                                      | 装配：控制器 / 守卫 / 异常过滤器、能力开关决定是否装载 Profile                                                              |
| `TC-ADAPTER-CLI-1~8`                                                   | `packages/agent-runtime/test/adapter-runtime.client.test.ts`                        | 平台侧客户端：端点、请求体逐字等于 §3、认证与链路头、失败分类、超时、地址规整                                               |
| `TC-ADAPTER-SVC-1~7`                                                   | `packages/agent-runtime/test/agent-invocation.adapted.test.ts`                      | 平台侧分流：`scope` / `runtime` / `trace` 随行、生效超时落在 `options.timeout_ms`、`adapted` 与 `native` 共用归一化与落记录 |
| `TC-ADAPTER-DOM-1~8`                                                   | `packages/adapter-sdk/test/adapter-domain.test.ts`                                  | 适配领域内核：Profile 标识、能力基线、错误翻译、超时取值                                                                    |
| `TC-ADAPTER-BASE-1~3` / `TC-ADAPTER-HTTP-1~6`                          | `packages/adapter-sdk/test/adapter-infrastructure.test.ts`                          | 适配基类与 HTTP 出站：请求头注入、超时、传输失败映射                                                                        |
| `TC-ADAPTER-REF-1~7` / `TC-ADAPTER-ROBUST-1~6`                         | `packages/adapter-sdk/test/adapter-reference.test.ts`、`adapter-robustness.test.ts` | 参考 Profile（`legacy-rest` / `openai-compat`）与畸形上游输入的鲁棒性                                                       |
| `TC-ADAPTER-EXEC-1~4` / `TC-ADAPTER-REG-1~2` / `TC-ADAPTER-STREAM-1~2` | `packages/adapter-sdk/test/adapter-runtime.test.ts`                                 | 执行服务、注册表与流式服务的运行时行为                                                                                      |
