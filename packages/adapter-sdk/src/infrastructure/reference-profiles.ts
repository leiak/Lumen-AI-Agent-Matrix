/**
 * 两个**参考 Profile**：① `legacy-rest`、② `openai-compat`。
 *
 * ## 为什么要有"参考 Profile"
 *
 * 契约 §5 定义了六类 Profile 的**映射方式**，但没定义任何一个具体 Profile。
 * 没有具体 Profile，`adapted` 这条接入模式就无法端到端跑通——
 * 文档里的契约永远停留在纸面。
 *
 * 参考 Profile 的定位是**契约的可执行样例**：
 *   - 它们把契约 §5 的映射规则逐条实现成代码；
 *   - 它们的 `config_schema` 是 `adapter_config` 的**可校验**真源；
 *   - 它们是接入新存量系统时的**起手模板**——复制一份、改 `config_schema`
 *     与 `adapter_config`，就是一个新的 Profile。
 *
 * ## 为什么参考 Profile **不含**异步
 *
 * 契约 §5.1 说 HTTP REST 的异步要上游有"提交 + 查询"两段式接口。
 * 参考实现只覆盖了**调用与流式**这两条主链路——两段式异步要引入
 * 任务状态映射、`poll_url` 生成、取消语义（`cancelTask`），
 * 是一整套独立机制，而不是"多一个 HTTP 调用"。
 *
 * 所以两个参考 Profile 的 `async_task` / `cancel` 都声明为 `false`：
 * 声明 `true` 而不实现，会让调用方拿到一个"受理成功但永远查不到"的假任务。
 * 该缺口登记在 `docs/contracts/adapter-contract.md` §12 的已知限制里。
 *
 * ## 标识合法性
 *
 * 契约 §3.1：标识必须匹配 `^[a-z][a-z0-9_-]{1,63}$`（2~64 位），
 * 且**进程内全局唯一**。两个参考 Profile 的标识都满足。
 */

import type { Adapter, AdapterProfile } from "../domain";

import { LegacyRestAdapter } from "./legacy-rest.adapter";
import { OpenAiCompatAdapter } from "./openai-compat.adapter";
import type { OutboundHttpClient } from "./outbound-http.client";

/** 参考 Profile ①：HTTP REST 存量接口。 */
export const LEGACY_REST_PROFILE: AdapterProfile = {
  id: "legacy-rest",
  version: "1.0.0",
  display_name: "HTTP REST 存量接口",
  capabilities: {
    invoke: true,
    stream: true,
    async_task: false,
    cancel: false,
    health: true,
  },
  config_schema: {
    type: "object",
    required: ["routes"],
    additionalProperties: false,
    properties: {
      routes: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          required: ["capability", "path"],
          additionalProperties: false,
          properties: {
            capability: { type: "string", minLength: 1 },
            path: { type: "string", minLength: 1 },
            method: { type: "string", enum: ["POST", "GET", "PUT", "PATCH"] },
            field_map: { type: "object", additionalProperties: { type: "string" } },
            headers: { type: "object", additionalProperties: { type: "string" } },
          },
        },
      },
      error_map: { type: "object", additionalProperties: { type: "number" } },
      delta_field: { type: "string", minLength: 1 },
    },
  },
};

/** 参考 Profile ②：OpenAI 兼容接口。 */
export const OPENAI_COMPAT_PROFILE: AdapterProfile = {
  id: "openai-compat",
  version: "1.0.0",
  display_name: "OpenAI 兼容接口",
  capabilities: {
    invoke: true,
    stream: true,
    async_task: false,
    cancel: false,
    health: true,
  },
  config_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      model: { type: "string", minLength: 1 },
      models: { type: "object", additionalProperties: { type: "string" } },
      invoke_path: { type: "string", minLength: 1 },
      messages_map: {
        type: "object",
        additionalProperties: false,
        properties: {
          input_field: { type: "string", minLength: 1 },
          role_field: { type: "string", minLength: 1 },
          content_field: { type: "string", minLength: 1 },
          text_field: { type: "string", minLength: 1 },
          default_role: { type: "string", minLength: 1 },
        },
      },
      error_map: { type: "object", additionalProperties: { type: "number" } },
    },
  },
};

/** 全部参考 Profile（按注册顺序）。 */
export const REFERENCE_PROFILES: readonly AdapterProfile[] = [
  LEGACY_REST_PROFILE,
  OPENAI_COMPAT_PROFILE,
];

/** 参考 Profile 与其实现的配对。 */
export interface ReferenceAdapter {
  readonly profile: AdapterProfile;
  readonly adapter: Adapter;
}

/**
 * 构造参考 Profile 的实现。
 *
 * @param http 出站 HTTP 客户端（基础设施层的唯一出网口）。
 *
 * **不需要传配置**：私有配置（路由表、模型名、字段映射）在调用时
 * 从 `ctx.adapter_config` 读取，适配器实例只持有代码。
 */
export function createReferenceAdapters(http: OutboundHttpClient): ReferenceAdapter[] {
  return [
    {
      profile: LEGACY_REST_PROFILE,
      adapter: new LegacyRestAdapter(LEGACY_REST_PROFILE.id, http),
    },
    {
      profile: OPENAI_COMPAT_PROFILE,
      adapter: new OpenAiCompatAdapter(OPENAI_COMPAT_PROFILE.id, http),
    },
  ];
}
