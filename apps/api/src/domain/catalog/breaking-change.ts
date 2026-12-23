/**
 * 破坏性变更检测——**纯函数**。
 *
 * **契约依据**：`docs/contracts/version-compat.md` §6 §7（判定表与检测算法）、
 * `docs/contracts/openapi.yaml` 的 `createAgentVersion`（`allow_breaking` 查询参数）。
 *
 * ## 这个函数回答什么
 *
 * 给定"旧版本 Manifest"与"新版本 Manifest"，回答：**这次变更是不是破坏性的**。
 *
 * `allow_breaking=true` **不是**绕过检测的开关，而是调用方对"我确认这次变更是破坏性的"的
 * **显式声明**（version-compat §8）。平台在检测到破坏性差异而调用方未声明时**拒绝**该次提交——
 * 所以检测必须**准**：漏判会让下游在升级后被静默打断，误判会让正常的小版本发布被卡住。
 *
 * ## 判定口径
 *
 * 差异只按**结构**判定，**不**按值判定：
 *
 * - 字段增删、类型变化、枚举取值增删 → 看的是"形状"；
 * - 字段**值**变了（例如 `agent.version` 从 `1.0.0` 改成 `1.1.0`、`runtime.timeout_ms` 调大）
 *   → **不是**破坏性变更（下游能接受新值），因此**不产生**差异条目。
 *
 * 这也是为什么 `agent.version` 本身不会出现在差异清单里：发布新版本必然要改它，
 * 否则每次发版都会被判成破坏性。
 *
 * ## 能力按**名字**对齐，不按数组下标
 *
 * 能力数组的顺序没有语义（调用方按名字找能力）。按下标对齐会把
 * "在第 0 位插入一个新能力"误判成"删除了第 0 个能力、修改了第 1 个能力"——
 * 那会让一次纯新增被判成破坏性。
 *
 * 本文件属于 `domain` 层：**不含** SQL、不含 NestJS 装饰器、不含数据库驱动（ES-10）。
 */

import { canonicalJson } from "../registration/canonical-json";

/** 差异类型（与 version-compat §7.2 的判定表一一对应）。 */
export type BreakingDiffKind =
  /** 删除字段。破坏性。 */
  | "field_removed"
  /** 新增**可选**字段。兼容。 */
  | "field_added_optional"
  /** 新增**必填**字段。破坏性。 */
  | "field_added_required"
  /** 类型收紧（或值域收紧）。破坏性。 */
  | "type_narrowed"
  /** 类型放宽。兼容。 */
  | "type_widened"
  /** 枚举取值删除。破坏性。 */
  | "enum_value_removed"
  /** 枚举取值新增。兼容。 */
  | "enum_value_added"
  /** 能力 `input_schema` / `output_schema` 新增必填属性。破坏性。 */
  | "required_prop_added"
  /** 必填属性移除。兼容。 */
  | "required_prop_removed"
  /** Schema 属性删除。破坏性。 */
  | "property_removed"
  /** Schema 属性新增。兼容。 */
  | "property_added"
  /** 删除能力。破坏性。 */
  | "capability_removed"
  /** 新增能力。兼容。 */
  | "capability_added"
  /** 流式 / 异步能力由支持改为不支持。破坏性。 */
  | "stream_or_async_disabled"
  /** `metadata` 内容变化。兼容（`metadata` 不参与校验）。 */
  | "metadata_changed";

/** 一条差异。 */
export interface BreakingDiff {
  readonly kind: BreakingDiffKind;
  /** JSON Pointer 风格的路径（如 `/capabilities/review/input_schema`）。 */
  readonly path: string;
  readonly breaking: boolean;
  /** 补充说明（人类可读）。 */
  readonly detail?: string;
}

/**
 * 破坏性的差异类型闭集。
 *
 * 这是 **version-compat §7.2 在代码里的唯一镜像**——`DiffSink.add` 由它推导
 * 每条差异的 `breaking` 标记，调用点不再各写各的布尔值。
 * 改了 §7.2 的清单，**这里必须同步改**（有单测守着这条一致性）。
 */
const BREAKING_KINDS: ReadonlySet<BreakingDiffKind> = new Set<BreakingDiffKind>([
  "field_removed",
  "field_added_required",
  "type_narrowed",
  "enum_value_removed",
  "required_prop_added",
  "property_removed",
  "capability_removed",
  "stream_or_async_disabled",
]);

/** 判断差异集合里是否有破坏性差异。 */
export function hasBreakingChanges(diffs: readonly BreakingDiff[]): boolean {
  return diffs.some((diff) => diff.breaking);
}

/** 是否是普通对象（排除数组与 null）。 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 读取对象上的一级字段。 */
function prop(source: unknown, key: string): unknown {
  return isPlainObject(source) ? source[key] : undefined;
}

/** 值的 JSON 类型名。 */
function jsonTypeOf(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "array";
  }
  if (typeof value === "number") {
    return Number.isInteger(value) ? "integer" : "number";
  }
  return typeof value;
}

/**
 * 比较两个"类型声明"，返回 `same` / `narrowed` / `widened` / `changed`。
 *
 * 类型声明既可以是单个字符串（`"string"`），也可以是数组（`["string","null"]`）。
 * `null` 是**最宽**的类型：可空 → 不可空是收紧，反过来是放宽。
 */
function compareTypes(
  oldType: unknown,
  newType: unknown,
): "same" | "narrowed" | "widened" | "changed" {
  const oldSet = new Set(
    (Array.isArray(oldType) ? oldType : [oldType]).filter(
      (item): item is string => typeof item === "string",
    ),
  );
  const newSet = new Set(
    (Array.isArray(newType) ? newType : [newType]).filter(
      (item): item is string => typeof item === "string",
    ),
  );
  if (oldSet.size === newSet.size && [...oldSet].every((item) => newSet.has(item))) {
    return "same";
  }
  const oldHasNull = oldSet.has("null");
  const newHasNull = newSet.has("null");
  if (oldHasNull && !newHasNull) {
    return "narrowed";
  }
  if (!oldHasNull && newHasNull) {
    return "widened";
  }
  const oldSubset = [...oldSet].every((item) => newSet.has(item));
  const newSubset = [...newSet].every((item) => oldSet.has(item));
  if (newSubset && !oldSubset) {
    return "narrowed";
  }
  if (oldSubset && !newSubset) {
    return "widened";
  }
  return "changed";
}

/** 值域类约束：收紧即破坏性。 */
const VALUE_BOUNDS = new Set(["maxLength", "minLength", "maximum", "minimum", "exclusiveMaximum"]);

/** 数值约束的"更紧"判定。 */
function isTighterBound(key: string, oldValue: unknown, newValue: unknown): boolean | undefined {
  if (typeof oldValue !== "number" || typeof newValue !== "number") {
    return undefined;
  }
  if (key === "maxLength" || key === "maximum" || key === "exclusiveMaximum") {
    return newValue < oldValue;
  }
  return newValue > oldValue;
}

/** 差异收集器。 */
class DiffSink {
  readonly diffs: BreakingDiff[] = [];

  /**
   * 记录一条差异。
   *
   * `breaking` **由种类推导**，不在调用点写死：`BREAKING_KINDS` 是
   * version-compat §7.2 在代码里的**唯一镜像**。如果这里再让调用点传一遍
   * 布尔值，就有了两个真源——新增一种差异时忘了改其中一处，
   * 破坏性判定就会**静默失真**（要么漏判，要么误判）。
   */
  add(kind: BreakingDiffKind, path: string, detail?: string): void {
    const breaking = BREAKING_KINDS.has(kind);
    this.diffs.push(
      detail === undefined ? { kind, path, breaking } : { kind, path, breaking, detail },
    );
  }
}

/**
 * 差异两个 **JSON Schema** 节点。
 *
 * Schema 语境下的关键词有专门语义（`required` 是数组、`properties` 是子 Schema 的映射），
 * 不能按普通对象处理——否则"新增必填属性"会被记成"新增了 `required` 这个字段"，
 * 判不出破坏性。
 */
function diffSchema(oldSchema: unknown, newSchema: unknown, path: string, sink: DiffSink): void {
  // ---- properties ----
  const oldProperties = prop(oldSchema, "properties");
  const newProperties = prop(newSchema, "properties");
  if (isPlainObject(oldProperties) && isPlainObject(newProperties)) {
    for (const key of Object.keys(oldProperties)) {
      if (!(key in newProperties)) {
        sink.add("property_removed", `${path}/properties/${key}`, `属性 ${key} 被删除`);
      }
    }
    for (const key of Object.keys(newProperties)) {
      if (!(key in oldProperties)) {
        sink.add("property_added", `${path}/properties/${key}`, `新增属性 ${key}`);
      }
    }
    for (const key of Object.keys(oldProperties)) {
      if (key in newProperties) {
        diffSchema(oldProperties[key], newProperties[key], `${path}/properties/${key}`, sink);
      }
    }
  } else if (isPlainObject(oldProperties) && !isPlainObject(newProperties)) {
    sink.add("property_removed", `${path}/properties`, "整个 properties 被删除");
  } else if (!isPlainObject(oldProperties) && isPlainObject(newProperties)) {
    sink.add("property_added", `${path}/properties`, "新增 properties");
  }

  // ---- required ----
  const oldRequired = prop(oldSchema, "required");
  const newRequired = prop(newSchema, "required");
  if (Array.isArray(oldRequired) || Array.isArray(newRequired)) {
    const oldSet = new Set(
      (Array.isArray(oldRequired) ? oldRequired : []).filter(
        (item): item is string => typeof item === "string",
      ),
    );
    const newSet = new Set(
      (Array.isArray(newRequired) ? newRequired : []).filter(
        (item): item is string => typeof item === "string",
      ),
    );
    for (const key of oldSet) {
      if (!newSet.has(key)) {
        sink.add(
          "required_prop_removed",
          `${path}/required/${key}`,
          `必填属性 ${key} 被移除（放宽）`,
        );
      }
    }
    for (const key of newSet) {
      if (!oldSet.has(key)) {
        sink.add(
          "required_prop_added",
          `${path}/required/${key}`,
          `新增必填属性 ${key}（下游不提供即失败）`,
        );
      }
    }
  }

  // ---- enum ----
  const oldEnum = prop(oldSchema, "enum");
  const newEnum = prop(newSchema, "enum");
  if (Array.isArray(oldEnum) && Array.isArray(newEnum)) {
    const oldSet = new Set(oldEnum.map((item) => canonicalJson(item)));
    const newSet = new Set(newEnum.map((item) => canonicalJson(item)));
    for (const item of oldSet) {
      if (!newSet.has(item)) {
        sink.add("enum_value_removed", `${path}/enum`, `枚举取值 ${item} 被删除`);
      }
    }
    for (const item of newSet) {
      if (!oldSet.has(item)) {
        sink.add("enum_value_added", `${path}/enum`, `新增枚举取值 ${item}`);
      }
    }
  } else if (Array.isArray(oldEnum) && !Array.isArray(newEnum)) {
    sink.add("enum_value_removed", `${path}/enum`, "枚举约束被删除");
  }

  // ---- type ----
  const oldType = prop(oldSchema, "type");
  const newType = prop(newSchema, "type");
  if (oldType !== undefined || newType !== undefined) {
    const verdict = compareTypes(oldType, newType);
    if (verdict === "narrowed" || verdict === "changed") {
      sink.add(
        "type_narrowed",
        `${path}/type`,
        `类型由 ${canonicalJson(oldType)} 改为 ${canonicalJson(newType)}`,
      );
    } else if (verdict === "widened") {
      sink.add(
        "type_widened",
        `${path}/type`,
        `类型由 ${canonicalJson(oldType)} 放宽为 ${canonicalJson(newType)}`,
      );
    }
  }

  // ---- items ----
  const oldItems = prop(oldSchema, "items");
  const newItems = prop(newSchema, "items");
  if (oldItems !== undefined && newItems !== undefined) {
    diffSchema(oldItems, newItems, `${path}/items`, sink);
  }

  // ---- 值域约束与其它关键词 ----
  // 已经被上面逐项处理过的关键词不再走通用增删判定——否则"新增 required 数组"
  // 会同时被记成"新增了 required 这个字段"，把一条破坏性差异算成两条。
  const handled = new Set(["properties", "required", "type", "enum", "items"]);
  for (const key of Object.keys(isPlainObject(oldSchema) ? oldSchema : {})) {
    if (handled.has(key)) {
      continue;
    }
    if (!(key in (isPlainObject(newSchema) ? newSchema : {}))) {
      sink.add("field_removed", `${path}/${key}`, `Schema 关键词 ${key} 被删除`);
    }
  }
  for (const key of Object.keys(isPlainObject(newSchema) ? newSchema : {})) {
    if (handled.has(key)) {
      continue;
    }
    if (!(key in (isPlainObject(oldSchema) ? oldSchema : {}))) {
      sink.add("field_added_optional", `${path}/${key}`, `新增 Schema 关键词 ${key}`);
    }
  }
  for (const key of VALUE_BOUNDS) {
    const oldValue = prop(oldSchema, key);
    const newValue = prop(newSchema, key);
    if (oldValue === undefined || newValue === undefined) {
      continue;
    }
    const tighter = isTighterBound(key, oldValue, newValue);
    if (tighter === true) {
      sink.add(
        "type_narrowed",
        `${path}/${key}`,
        `值域收紧：${key} 由 ${canonicalJson(oldValue)} 改为 ${canonicalJson(newValue)}`,
      );
    } else if (tighter === false) {
      sink.add(
        "type_widened",
        `${path}/${key}`,
        `值域放宽：${key} 由 ${canonicalJson(oldValue)} 改为 ${canonicalJson(newValue)}`,
      );
    }
  }
  const oldPattern = prop(oldSchema, "pattern");
  const newPattern = prop(newSchema, "pattern");
  if (
    typeof oldPattern === "string" &&
    typeof newPattern === "string" &&
    oldPattern !== newPattern
  ) {
    sink.add("type_narrowed", `${path}/pattern`, "正则约束变化（无法判定宽窄，按收紧处理）");
  }
}

/** 差异两个普通值（Manifest 体的字段）。 */
function diffValue(oldValue: unknown, newValue: unknown, path: string, sink: DiffSink): void {
  if (isPlainObject(oldValue) && isPlainObject(newValue)) {
    diffBody(oldValue, newValue, path, sink);
    return;
  }
  const oldType = jsonTypeOf(oldValue);
  const newType = jsonTypeOf(newValue);
  if (oldType === newType) {
    return;
  }
  if (oldType === "null") {
    sink.add("type_widened", path, `类型由 null 放宽为 ${newType}`);
    return;
  }
  if (newType === "null") {
    sink.add("type_narrowed", path, `类型由 ${oldType} 收紧为 null`);
    return;
  }
  sink.add("type_narrowed", path, `类型由 ${oldType} 改为 ${newType}`);
}

/** 差异两个普通对象（Manifest 体）。 */
function diffBody(
  oldObject: Record<string, unknown>,
  newObject: Record<string, unknown>,
  path: string,
  sink: DiffSink,
): void {
  for (const key of Object.keys(oldObject)) {
    if (!(key in newObject)) {
      sink.add("field_removed", `${path}/${key}`, `字段 ${key} 被删除`);
    }
  }
  for (const key of Object.keys(newObject)) {
    if (!(key in oldObject)) {
      sink.add("field_added_optional", `${path}/${key}`, `新增字段 ${key}`);
    }
  }
  for (const key of Object.keys(oldObject)) {
    if (!(key in newObject)) {
      continue;
    }
    const childPath = `${path}/${key}`;
    if (key === "input_schema" || key === "output_schema") {
      diffSchema(oldObject[key], newObject[key], childPath, sink);
      continue;
    }
    diffValue(oldObject[key], newObject[key], childPath, sink);
  }
}

/** 能力块里"能力名 → 能力对象"的索引。 */
function indexCapabilities(manifest: unknown): Map<string, Record<string, unknown>> {
  const index = new Map<string, Record<string, unknown>>();
  const capabilities = prop(manifest, "capabilities");
  if (!Array.isArray(capabilities)) {
    return index;
  }
  for (const capability of capabilities) {
    if (!isPlainObject(capability)) {
      continue;
    }
    const name = prop(capability, "name");
    if (typeof name === "string") {
      index.set(name, capability);
    }
  }
  return index;
}

/** 差异两组能力（按**名字**对齐）。 */
function diffCapabilities(oldManifest: unknown, newManifest: unknown, sink: DiffSink): void {
  const oldCapabilities = indexCapabilities(oldManifest);
  const newCapabilities = indexCapabilities(newManifest);

  for (const name of oldCapabilities.keys()) {
    if (!newCapabilities.has(name)) {
      sink.add("capability_removed", `/capabilities/${name}`, `能力 ${name} 被删除`);
    }
  }
  for (const name of newCapabilities.keys()) {
    if (!oldCapabilities.has(name)) {
      sink.add("capability_added", `/capabilities/${name}`, `新增能力 ${name}`);
    }
  }

  for (const [name, oldCapability] of oldCapabilities) {
    const newCapability = newCapabilities.get(name);
    if (newCapability === undefined) {
      continue;
    }
    const path = `/capabilities/${name}`;
    for (const key of ["input_schema", "output_schema"] as const) {
      const oldSchema = prop(oldCapability, key);
      const newSchema = prop(newCapability, key);
      if (oldSchema !== undefined && newSchema !== undefined) {
        diffSchema(oldSchema, newSchema, `${path}/${key}`, sink);
      }
    }
    for (const key of ["supports_stream", "supports_async"] as const) {
      const oldValue = prop(oldCapability, key);
      const newValue = prop(newCapability, key);
      if (oldValue === true && newValue === false) {
        sink.add(
          "stream_or_async_disabled",
          `${path}/${key}`,
          `${key} 由 true 改为 false（下游的流式 / 异步调用将失败）`,
        );
      }
    }
  }
}

/**
 * 检测两个 Manifest 之间的破坏性差异。
 *
 * @param oldManifest 当前版本的 Manifest（**基线**）；`null` 表示没有可比对的基线。
 * @param newManifest 待提交的新版本 Manifest。
 * @returns 差异清单（空数组 = 无差异）。
 */
export function detectBreakingChanges(
  oldManifest: unknown,
  newManifest: unknown,
): readonly BreakingDiff[] {
  const sink = new DiffSink();

  // 没有基线可比对 → 首次发布没有"破坏性"可言。
  if (!isPlainObject(oldManifest) || !isPlainObject(newManifest)) {
    return [];
  }

  // ---- Manifest 体（排除 capabilities 与 metadata）----
  const oldBody: Record<string, unknown> = {};
  const newBody: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(oldManifest)) {
    if (key !== "capabilities" && key !== "metadata") {
      oldBody[key] = value;
    }
  }
  for (const [key, value] of Object.entries(newManifest)) {
    if (key !== "capabilities" && key !== "metadata") {
      newBody[key] = value;
    }
  }
  diffBody(oldBody, newBody, "", sink);

  // ---- 能力 ----
  diffCapabilities(oldManifest, newManifest, sink);

  // ---- metadata：原样存储、不参与校验 → 一律兼容 ----
  const oldMetadata = prop(oldManifest, "metadata");
  const newMetadata = prop(newManifest, "metadata");
  if (canonicalJson(oldMetadata) !== canonicalJson(newMetadata)) {
    sink.add("metadata_changed", "/metadata", "metadata 内容变化（不参与校验）");
  }

  return sink.diffs;
}
