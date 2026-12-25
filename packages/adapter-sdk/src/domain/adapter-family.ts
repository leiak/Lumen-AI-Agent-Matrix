/**
 * 六类 Profile 的**协议家族**（契约 §5）。
 *
 * **契约依据**：[适配器契约 §5](../../../../docs/contracts/adapter-contract.md)
 * 「六类 Profile 的映射方式」：
 *
 * | # | 家族              | 出站形态                                    |
 * | - | ----------------- | ------------------------------------------- |
 * | ① | `http-rest`       | `POST {base_url}{invoke_path}`，JSON        |
 * | ② | `openai-compat`   | `POST {base_url}/chat/completions`          |
 * | ③ | `grpc-web`        | gRPC-web 帧（`application/grpc-web+proto`）|
 * | ④ | `form-urlencoded` | `application/x-www-form-urlencoded`         |
 * | ⑤ | `soap`            | SOAP Envelope（`text/xml`）                 |
 * | ⑥ | `internal-service`| 平台内部服务调用（`http`/`grpc`/`mq`）     |
 *
 * ## 为什么家族**不等于** Profile 标识
 *
 * 家族是**协议形态**（怎么拼请求、怎么解析响应），Profile 标识是**注册项**
 * （`legacy-rest`、`openai-compat`……）。一个家族可以有多个 Profile：
 * 同一个 REST 形态，不同的存量系统各自的 `adapter_config`（字段映射、错误映射）
 * 都不一样——所以它们是**不同的 Profile**，但共享**同一个家族实现**。
 *
 * ## 与作废设计的切割
 *
 * 归档稿（`docs/_archive/info.md` §8.5）列的适配器类型是
 * `http_json` / `openai_compatible` / `mcp` / `grpc` / `mq` / `custom`，
 * 那是 **ADR-0012 §1 的 `adapters/` 目录布局**（C-66 裁决**作废**）里的目录名，
 * 不是协议家族：那份清单里混着目录结构（`grpc` / `mq` 是传输）、
 * 协议家族（`http_json`）与一句"自定义脚本适配"（`custom`）。
 * 契约 §5 的六类是**按出站形态**划的，本文件按 §5 落地。
 */

/** 协议家族。 */
export type AdapterFamily =
  "http-rest" | "openai-compat" | "grpc-web" | "form-urlencoded" | "soap" | "internal-service";

/** 全部家族（顺序即契约 §5 的编号顺序）。 */
export const ADAPTER_FAMILIES: readonly AdapterFamily[] = [
  "http-rest",
  "openai-compat",
  "grpc-web",
  "form-urlencoded",
  "soap",
  "internal-service",
];

/** 家族是否受支持。 */
export function isKnownAdapterFamily(value: string): value is AdapterFamily {
  return (ADAPTER_FAMILIES as readonly string[]).includes(value);
}

/** 契约 §5 的六类家族各自的**能力上界**。 */
export interface FamilyCapabilityBaseline {
  readonly invoke: boolean;
  readonly stream: boolean;
  readonly async_task: boolean;
  readonly cancel: boolean;
  readonly health: boolean;
}

/**
 * 各家族的能力上界。
 *
 * 契约 §5 逐类写明了流式 / 异步的支持情况：
 *   - ① HTTP REST：上游是 chunked JSON 时可用 NDJSON 逐行转 `delta`；上游有
 *     "提交 + 查询"两段式接口时支持异步；
 *   - ② OpenAI 兼容：支持 SSE 流式；**异步不支持**（上游无任务模型）；
 *   - ③ gRPC-web：支持 server-streaming；**异步不支持**（客户端流式无任务模型）；
 *   - ④ 遗留表单：**流式不支持**（表单响应一次性返回）；有工单号 + 查询接口时支持异步；
 *   - ⑤ 私有 SOAP：**流式不支持**；"提交工单 + 轮询"模式可映射为异步；
 *   - ⑥ 内部服务：内部 MQ 消费模式可映射流式；内部任务系统可映射异步。
 *
 * 这些是**上界**，不是承诺——具体 Profile 还要看它声明的 `capabilities`。
 */
export const FAMILY_CAPABILITY_BASELINE: Readonly<Record<AdapterFamily, FamilyCapabilityBaseline>> =
  {
    "http-rest": { invoke: true, stream: true, async_task: true, cancel: true, health: true },
    "openai-compat": { invoke: true, stream: true, async_task: false, cancel: false, health: true },
    "grpc-web": { invoke: true, stream: true, async_task: false, cancel: false, health: true },
    "form-urlencoded": {
      invoke: true,
      stream: false,
      async_task: true,
      cancel: true,
      health: true,
    },
    soap: { invoke: true, stream: false, async_task: true, cancel: true, health: true },
    "internal-service": {
      invoke: true,
      stream: true,
      async_task: true,
      cancel: true,
      health: true,
    },
  };
