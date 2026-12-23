/**
 * Manifest 校验器。
 *
 * **真源**：`docs/contracts/agent-manifest.schema.json`（draft 2020-12）。
 * 本文件**不复制**任何一条规则——结构规则由 Ajv 编译真源执行，
 * 跨字段规则（R-01 / R-03 / R-07 / R-09）由本文件补充，
 * 每条规则的**错误码**一律从真源的 `x-platform-rules` 里读，不写死。
 *
 * 规则的分工（C-16 / M1-7）：
 *   - 真源 `allOf` 里的 if/then 覆盖 R-02 / R-04 / R-05 / R-06 / R-08 —— Ajv 直接执行，
 *     本文件只负责把 Ajv 的报错**翻译成对应的平台错误码**（否则这些违规会被笼统地
 *     报成 `20001`，与规则声明的码位不一致）。
 *   - JSON Schema 表达不了的跨字段比较（R-01 / R-03 / R-07 / R-09）由本文件补齐。
 *   - R-10（租户内名称唯一）与 R-11（依赖的能力存在）需要**查库**才能判定，
 *     不在领域层，由应用层用例处理。
 *
 * 领域层保持纯 TypeScript：不引 NestJS、不引数据库驱动（工程规范 ES-10）。
 */

import Ajv2020, { type ErrorObject, type ValidateFunction } from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { ERROR_CODES, AGENT_MANIFEST_SCHEMA } from "@agentvisor/protocol";

/** 单条校验错误。 */
export interface ManifestValidationError {
  /** JSON Pointer 路径（指向出错的字段）。 */
  readonly path: string;
  /** 触发错误的 JSON Schema 关键字（或平台规则 id）。 */
  readonly keyword: string;
  /** 人类可读的原因。 */
  readonly message: string;
  /** 平台错误码（来自真源 `x-platform-rules`）。 */
  readonly code: number;
  /** 平台规则编号（如 `R-03`）；结构错误为 `undefined`。 */
  readonly rule_id?: string;
}

export interface ManifestValidationSuccess {
  readonly ok: true;
  /** 结构合法的 Manifest。 */
  readonly manifest: Record<string, unknown>;
}

export interface ManifestValidationFailure {
  readonly ok: false;
  readonly errors: readonly ManifestValidationError[];
}

export type ManifestValidationResult = ManifestValidationSuccess | ManifestValidationFailure;

/** 真源里的平台规则条目。 */
interface PlatformRule {
  readonly id: string;
  readonly error_code: number;
  readonly title: string;
}

/** 从真源读出规则表与 `allOf` 分支 → 规则 id 的映射。 */
function readRules(schema: Record<string, unknown>): {
  rules: Map<string, PlatformRule>;
  allOfRuleIds: Map<number, string>;
} {
  const rawRules = schema["x-platform-rules"];
  const rules = new Map<string, PlatformRule>();
  if (Array.isArray(rawRules)) {
    for (const rule of rawRules as PlatformRule[]) {
      rules.set(rule.id, rule);
    }
  }
  const allOfRuleIds = new Map<number, string>();
  const allOf = schema["allOf"];
  if (Array.isArray(allOf)) {
    allOf.forEach((branch, index) => {
      const comment = (branch as { $comment?: unknown }).$comment;
      if (typeof comment === "string") {
        const match = /^(R-\d{2})\b/.exec(comment);
        if (match?.[1]) {
          allOfRuleIds.set(index, match[1]);
        }
      }
    });
  }
  return { rules, allOfRuleIds };
}

const SCHEMA = AGENT_MANIFEST_SCHEMA as Record<string, unknown>;
const { rules: PLATFORM_RULES, allOfRuleIds: ALL_OF_RULE_IDS } = readRules(SCHEMA);

/**
 * 取规则对应的平台错误码。
 *
 * 规则编号不在真源内时**抛错**：真源与代码漂移必须立刻暴露，
 * 而不是让调用方拿到一个编造的码位。
 */
function ruleCode(ruleId: string): number {
  const rule = PLATFORM_RULES.get(ruleId);
  if (!rule) {
    throw new Error(`Manifest 真源里没有规则 ${ruleId}，拒绝使用未登记的错误码（ES-53）。`);
  }
  return rule.error_code;
}

/** 真源声明支持的 `schema_version` 集合。 */
export function supportedSchemaVersions(): readonly string[] {
  const properties = SCHEMA["properties"] as Record<string, Record<string, unknown>> | undefined;
  const schemaVersion = properties?.["schema_version"];
  const versions = schemaVersion?.["enum"];
  return Array.isArray(versions) ? (versions as string[]) : [];
}

let compiled: ValidateFunction | undefined;

function getValidator(): ValidateFunction {
  if (compiled) {
    return compiled;
  }
  const ajv = new Ajv2020({
    // 真源带 `x-platform-rules` / `x-examples` 等平台扩展关键字，Ajv 的 strict 模式
    // 会把它们当"未知关键字"报错——它们由本文件消费，不是错误。
    strict: false,
    allErrors: true,
    validateFormats: true,
  });
  // `ajv-formats` 的插件类型绑定在 `Ajv` 上，而 2020 方言的类与它是两个类型；
  // 运行时行为一致（插件只调用 `addFormat`）。
  addFormats(ajv);
  compiled = ajv.compile(SCHEMA);
  return compiled;
}

/** 从 Ajv 错误的 `schemaPath` 里取出 `allOf` 分支序号。 */
function allOfIndex(schemaPath: string): number | undefined {
  const match = /^#\/allOf\/(\d+)/.exec(schemaPath);
  if (!match?.[1]) {
    return undefined;
  }
  return Number(match[1]);
}

/** 把 Ajv 的报错翻译成平台错误码。 */
function translateAjvError(error: ErrorObject): ManifestValidationError {
  const pointer = error.instancePath;
  const branch = allOfIndex(error.schemaPath);
  const ruleId = branch === undefined ? undefined : ALL_OF_RULE_IDS.get(branch);

  // R-06（contract_mode=adapted 必须声明 adapter）的码位是 20015，不是笼统的 20001。
  if (ruleId) {
    return {
      path: pointer,
      keyword: ruleId,
      message: `${ruleId}：${PLATFORM_RULES.get(ruleId)?.title ?? ruleId}`,
      code: ruleCode(ruleId),
      rule_id: ruleId,
    };
  }

  // `runtime.contract_mode` 取值非法时用专门的码位 20015（CONTRACT_MODE_UNSUPPORTED）：
  // 错误码定义写的是"contract_mode 不在支持列表，**或**该模式下缺少必填的适配器配置"，
  // 两种情形共用同一个码位。
  if (pointer === "/runtime/contract_mode") {
    const allowed = (error.params as { allowedValues?: unknown } | undefined)?.allowedValues;
    const allowedText = Array.isArray(allowed)
      ? allowed.filter((value): value is string => typeof value === "string").join(" | ")
      : "";
    return {
      path: pointer,
      keyword: error.keyword,
      message: `不支持的接入模式：${allowedText}`,
      code: ERROR_CODES.CONTRACT_MODE_UNSUPPORTED,
    };
  }

  // 能力声明里的 input_schema / output_schema 必须是 type=object 的 JSON Schema，
  // 违反时用专门的码位 20007（SCHEMA_INVALID），而不是笼统的 20001。
  if (/\/capabilities\/\d+\/(input|output)_schema/.test(pointer)) {
    const target = pointer.endsWith("/input_schema") ? "input_schema" : "output_schema";
    const indexMatch = /\/capabilities\/(\d+)\//.exec(pointer);
    return {
      path: pointer,
      keyword: error.keyword,
      message: `能力 ${indexMatch?.[1] ?? "?"} 的 ${target} 不是合法的 JSON Schema（type 必须为 object）`,
      code: ERROR_CODES.SCHEMA_INVALID,
    };
  }

  return {
    path: pointer,
    keyword: error.keyword,
    message: error.message ?? "不满足 Manifest Schema",
    code: ERROR_CODES.MANIFEST_INVALID,
  };
}

/** 读取对象上的一级字段，缺省返回 `undefined`。 */
function prop(source: unknown, key: string): unknown {
  if (source === null || typeof source !== "object" || Array.isArray(source)) {
    return undefined;
  }
  return (source as Record<string, unknown>)[key];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** 补充 JSON Schema 表达不了的跨字段规则。 */
function checkCrossFieldRules(manifest: Record<string, unknown>): ManifestValidationError[] {
  const errors: ManifestValidationError[] = [];

  // R-01：offline_timeout_sec >= heartbeat_interval_sec * 2
  const health = asRecord(prop(manifest, "health"));
  const heartbeat = health?.["heartbeat_interval_sec"];
  const offline = health?.["offline_timeout_sec"];
  if (typeof heartbeat === "number" && typeof offline === "number" && offline < heartbeat * 2) {
    errors.push({
      path: "/health/offline_timeout_sec",
      keyword: "R-01",
      message: `R-01：offline_timeout_sec(${offline}) 必须 ≥ heartbeat_interval_sec(${heartbeat}) × 2`,
      code: ruleCode("R-01"),
      rule_id: "R-01",
    });
  }

  // R-03：capabilities[].name 在本 Manifest 内唯一
  const capabilities = prop(manifest, "capabilities");
  if (Array.isArray(capabilities)) {
    const seen = new Map<string, number>();
    capabilities.forEach((capability, index) => {
      const name = prop(capability, "name");
      if (typeof name !== "string") {
        return;
      }
      const first = seen.get(name);
      if (first !== undefined) {
        errors.push({
          path: `/capabilities/${index}/name`,
          keyword: "R-03",
          message: `R-03：能力名「${name}」与第 ${first} 项重复`,
          code: ruleCode("R-03"),
          rule_id: "R-03",
        });
      } else {
        seen.set(name, index);
      }
    });
  }

  // R-07：runtime.base_url 的协议必须与 runtime.protocol 一致
  const runtime = asRecord(prop(manifest, "runtime"));
  const protocol = runtime?.["protocol"];
  const baseUrl = runtime?.["base_url"];
  if (typeof protocol === "string" && typeof baseUrl === "string") {
    const expected = `${protocol}://`;
    if (!baseUrl.startsWith(expected)) {
      errors.push({
        path: "/runtime/base_url",
        keyword: "R-07",
        message: `R-07：runtime.protocol=${protocol} 要求 base_url 以 ${expected} 开头`,
        code: ruleCode("R-07"),
        rule_id: "R-07",
      });
    }
  }

  // R-09：dependencies[].agent_name 不得等于 agent.name（禁止自依赖）
  const agentName = prop(prop(manifest, "agent"), "name");
  const dependencies = prop(manifest, "dependencies");
  if (typeof agentName === "string" && Array.isArray(dependencies)) {
    dependencies.forEach((dependency, index) => {
      const target = prop(dependency, "agent_name");
      if (target === agentName) {
        errors.push({
          path: `/dependencies/${index}/agent_name`,
          keyword: "R-09",
          message: `R-09：禁止依赖自身（agent_name=${String(target)}）`,
          code: ruleCode("R-09"),
          rule_id: "R-09",
        });
      }
    });
  }

  return errors;
}

/** 校验输入是否为对象。 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * 校验 Manifest。
 *
 * 校验顺序有意为之：**先版本、再结构、最后跨字段**——
 * 版本不支持时（20016）报版本错误比报一堆字段错误更有用。
 */
export function validateManifest(input: unknown): ManifestValidationResult {
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [
        {
          path: "",
          keyword: "type",
          message: "Manifest 必须是 JSON 对象",
          code: ERROR_CODES.MANIFEST_INVALID,
        },
      ],
    };
  }

  const errors: ManifestValidationError[] = [];

  // 20016：schema_version 不在支持集合内
  const version = input["schema_version"];
  if (typeof version === "string" && !supportedSchemaVersions().includes(version)) {
    errors.push({
      path: "/schema_version",
      keyword: "schema_version",
      message: `不支持的 Manifest 版本「${version}」`,
      code: ERROR_CODES.MANIFEST_VERSION_UNSUPPORTED,
    });
  }

  const validator = getValidator();
  if (!validator(input)) {
    for (const error of validator.errors ?? []) {
      errors.push(translateAjvError(error));
    }
  }

  // 结构错误存在时不再做跨字段检查——结构不成立时跨字段结论不可信。
  if (errors.length === 0) {
    errors.push(...checkCrossFieldRules(input));
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, manifest: input };
}
