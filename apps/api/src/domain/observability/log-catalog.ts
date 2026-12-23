/**
 * 日志目录 —— **级别闭集 / 属性键名 / LogQL 语义 / 脱敏管线**的代码真源。
 *
 * 契约依据：
 *   - `docs/platform/observability.md` §5（观测属性字典）、§8（O-29：日志查询
 *     返回内容必须已按脱敏规则处理）；
 *   - `docs/security/data-retention-and-masking.md` §3.2（M-01 ~ M-06 完全替换、
 *     M-11 `secret_ref` 部分打码）、§3.3（DM-08 / DM-09 / DM-10）；
 *   - `docs/contracts/openapi.yaml` 的 `getAgentLogs`（`level` 枚举闭集）。
 *
 * ## 与指标目录（`metric-catalog.ts`）是同一套思路
 *
 * `openapi.yaml` 是**契约面**，本文件是**实现面**；两者必须逐字一致，
 * 由门禁脚本双向比对。之所以不把 openapi 当运行时真源：契约文件是给调用方看的，
 * 让运行时去解析一份 YAML 再拼查询语句，等于把"契约漂移"从编译期推到运行期。
 *
 * ## 为什么 LogQL 的过滤条件**必须**用管道语法
 *
 * Loki 里只有 **stream label**（索引标签）能写进 `{…}` 选择器；
 * 平台关心的 `trace_id` / `level` / `event` 全都是**结构化元数据**，
 * 写进选择器会**匹配不到任何 stream**（实测返回 0 条）。
 * 结构化元数据的过滤**只能**写成管道：`{…} | agentvisor_level="info"`。
 *
 * ## 为什么级别**不**用 Loki 的 `detected_level`
 *
 * `detected_level` 是 Loki **自己**从记录里推断出来的字段，实测优先级是
 * 「记录里的 `level` 属性 > **正文里的 level 关键词** > severity」。
 * 于是 `"handled error response"` 这样一条正常日志会被判成 `error`——
 * 这是**后端的猜测**，不是智能体的声明。
 * 平台只认智能体**显式声明**的 `agentvisor.level`（闭集四值）。
 *
 * ## 领域层保持纯 TypeScript
 *
 * 不引 NestJS、不引数据库驱动、不引 HTTP 客户端（工程规范 ES-10）。
 */

/** 日志级别闭集（openapi `LogEntry.level` 的枚举）。 */
export type LogLevel = "debug" | "info" | "warn" | "error";

/** 级别闭集（闭集外一律降级，不做大小写归一、不做前缀匹配）。 */
export const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];

/**
 * Loki **索引标签**键名。
 *
 * Loki 按 Prometheus 的标签名规范把 `.` 规范化成 `_`，所以
 * `agentvisor.tenant_id` 在 Loki 侧叫 `agentvisor_tenant_id`。
 *
 * 这个集合是**闭集**：ADR-0011 §3 决策 7 明确只有这四个字段可以当索引标签，
 * 其余属性一律进结构化元数据——否则 stream 基数会随属性维度爆炸。
 */
export const LOKI_INDEX_LABEL_KEYS = {
  tenant_id: "agentvisor_tenant_id",
  project_id: "agentvisor_project_id",
  agent_id: "agentvisor_agent_id",
  service: "service_name",
} as const;

/**
 * 平台规范日志属性 → Loki **结构化元数据**键名。
 *
 * 规范属性名是 `agentvisor.<字段>`（观测属性字典 §5），落库时点号被规范化成下划线。
 *
 * ## 为什么**必须**带 `agentvisor.` 前缀
 *
 * 不带前缀就会和 OTel 的**原生字段**撞车：Loki 把 OTLP 的原生 `traceId` 写成
 * `trace_id` 这个结构化元数据键，**同名属性会被原生值覆盖**（实测：
 * 同时发 `traceId=abc…` 与 `trace_id=tr_…` 时，落库只剩原生值）。
 * 而 OTel 原生 trace id 是 W3C 的 32 位十六进制，和平台自己的
 * `tr_<ULID26>`（C-19）**不是同一个东西**——撞车等于把平台链路 ID 弄丢。
 */
export const LOG_ATTRIBUTE_KEYS = {
  level: "agentvisor_level",
  event: "agentvisor_event",
  trace_id: "agentvisor_trace_id",
  span_id: "agentvisor_span_id",
  request_id: "agentvisor_request_id",
  capability: "agentvisor_capability",
} as const;

/** 完全替换后的固定串（与 `packages/logger` 的 `REDACTED` 逐字一致）。 */
export const REDACTED = "[REDACTED]";

/**
 * 判定一个字符串是不是闭集内的级别。
 *
 * **不做**大小写归一：`"INFO"` 不是 `"info"`。日志级别来自智能体的**声明**，
 * 声明不合法就当没声明（`undefined`），而不是猜一个最接近的——
 * 猜错的后果是"错误日志被当成正常日志"，那是会误导排障的。
 */
export function normalizeLogLevel(value: unknown): LogLevel | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  return (LOG_LEVELS as readonly string[]).includes(value) ? (value as LogLevel) : undefined;
}

/** 查询作用域：平台强制注入的三元组（调用方**不可**传入）。 */
export interface LogQueryScope {
  readonly tenant_id: string;
  readonly project_id: string;
  readonly agent_id: string;
}

/** 日志过滤条件（全部可选；空条件 = 不筛选）。 */
export interface LogQueryFilters {
  readonly level?: LogLevel | undefined;
  readonly trace_id?: string | undefined;
}

/**
 * 生成 LogQL 查询串（**平台生成**，调用方不可自定义）。
 *
 * 两条硬约束在这里落地：
 *   - O-24 同构：**强制注入** `tenant_id` / `project_id` / `agent_id` 三个
 *     索引标签匹配（这是租户隔离的第一段）；
 *   - 过滤条件一律走**管道**（结构化元数据不能写进选择器，见文件头说明）。
 */
export function buildLogQuery(scope: LogQueryScope, filters: LogQueryFilters): string {
  const selector =
    `{${LOKI_INDEX_LABEL_KEYS.tenant_id}="${escapeLogQL(scope.tenant_id)}",` +
    ` ${LOKI_INDEX_LABEL_KEYS.project_id}="${escapeLogQL(scope.project_id)}",` +
    ` ${LOKI_INDEX_LABEL_KEYS.agent_id}="${escapeLogQL(scope.agent_id)}"}`;
  const pipes: string[] = [];
  if (filters.level !== undefined) {
    pipes.push(`| ${LOG_ATTRIBUTE_KEYS.level}="${escapeLogQL(filters.level)}"`);
  }
  if (filters.trace_id !== undefined && filters.trace_id !== "") {
    pipes.push(`| ${LOG_ATTRIBUTE_KEYS.trace_id}="${escapeLogQL(filters.trace_id)}"`);
  }
  return pipes.length === 0 ? selector : `${selector} ${pipes.join(" ")}`;
}

/**
 * 转义 LogQL 的字符串字面量。
 *
 * 与 PromQL 同规则：`\` → `\\`，`"` → `\"`。
 * 租户 / 项目 / 智能体 id 都是平台自己生成的（字符集受控），但**注入的是
 * 查询语句**，多一层转义没有成本，少一层就是一条注入路径。
 */
function escapeLogQL(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * `secret_ref` 的形态：`secret://<scope>/<id>/<name>`。
 *
 * 捕获的是 `secret://` 之后的**整段路径**（到空白 / 引号 / 逗号为止），
 * 由替换函数按段数决定保留几段：
 *   - 三段（`scope/id/name`，规范形态）→ 保留 scope 与 id，name 打码（M-11 / DM-09）；
 *   - 段数不足（**非规范形态**）→ 保留前面的段，**最后一段打码**——
 *     形态不对意味着分不清哪段是密钥名，宁可多打码也不能漏（SC-11）。
 *
 * 不能只匹配三段：漏网的非规范形态会**原样**进入日志——
 * 那正是"密钥名进了日志"这条路。
 */
const SECRET_REF_PATTERN = /secret:\/\/([^\s"'`,;)\]}]*)/g;

/**
 * 日志正文脱敏。
 *
 * 两条规则：
 *   ① **部分打码**（M-11 / DM-09 / SC-11）：`secret://scope/id/name`
 *      → `secret://scope/id/[REDACTED]`——scope 与 id 保留（审计要靠它们定位），
 *      name 段打码；
 *   ② **完全替换**（M-01 ~ M-06）：正文里 `<敏感字段名><= 或 :><值>` 的**值**
 *      替换为 `[REDACTED]`——DM-08 明确**不留明文前后缀**。
 *
 * ## 为什么正文也要脱敏
 *
 * 脱敏字典 M-01 ~ M-06 的适用位置里写着"日志"，但那条规则的匹配方式是
 * **字段名匹配**——而日志正文是**自由文本**，没有字段名。所以这里补一层
 * "键值形态"的识别：`token=xxx` / `"token":"xxx"` / `token: xxx`。
 * 识别不到键值形态的散文（比如"我拿到了密码是 abc"）不在覆盖范围内——
 * 这是**已知的边界**，写在这里而不是假装它不存在。
 */
export function maskLogText(text: string, redactFields: readonly string[]): string {
  if (text.length === 0) {
    return text;
  }
  // ① 部分打码：secret_ref 的 name 段。
  const withoutSecretNames = maskSecretRefs(text);
  // ② 完全替换：键值形态的敏感字段。
  return applyKeyValueMask(withoutSecretNames, redactFields);
}

/**
 * 把正文里的 `secret://…` 引用按 M-11 部分打码。
 *
 * 单独成函数：`maskLogAttributes` 处理 `secret_ref` 字段时也用它，
 * 保证"正文里的引用"与"字段值里的引用"是**同一条**规则（DM-07）。
 */
function maskSecretRefs(text: string): string {
  return text.replace(SECRET_REF_PATTERN, (match, path: string) => {
    if (path.length === 0) {
      return match;
    }
    const segments = path.split("/");
    const last = segments[segments.length - 1];
    if (last === undefined || last.length === 0) {
      return match;
    }
    const keep = segments.slice(0, segments.length - 1);
    if (keep.length === 0) {
      return `secret://${REDACTED}`;
    }
    return `secret://${keep.join("/")}/${REDACTED}`;
  });
}

/**
 * 日志属性脱敏。
 *
 *   - 字段名命中名单 → **整个值**替换（M-01 ~ M-06）；
 *   - 字段名是 `secret_ref` → **部分打码**（M-11），不是完全替换；
 *   - 其余字段的值 → 走一遍正文脱敏（值里可能嵌着 `secret://` 或 `token=xxx`）。
 */
export function maskLogAttributes(
  attributes: Readonly<Record<string, string>>,
  redactFields: readonly string[],
): Record<string, string> {
  const masked: Record<string, string> = {};
  for (const [key, value] of Object.entries(attributes)) {
    const lower = key.toLowerCase();
    if (lower === "secret_ref") {
      // M-11：部分打码，保留 scope 与 id。
      masked[key] = maskSecretRefs(value);
      continue;
    }
    if (matchesRedactField(lower, redactFields)) {
      // M-01 ~ M-06：完全替换，不留明文前后缀（DM-08）。
      masked[key] = REDACTED;
      continue;
    }
    masked[key] = maskLogText(value, redactFields);
  }
  return masked;
}

/** 字段名是否命中脱敏名单（大小写不敏感，**精确**匹配字段名）。 */
function matchesRedactField(lowerKey: string, redactFields: readonly string[]): boolean {
  return redactFields.some((field) => field.toLowerCase() === lowerKey);
}

/**
 * 键值形态识别。
 *
 * 覆盖四种写法：
 *   - `token=xxx` / `token: xxx`；
 *   - JSON 的 `"token":"xxx"`（键名后面多一个引号，所以模式里带 `["']?`）；
 *   - 引号值 `"xxx"` / `'xxx'`（替换后**保留**引号，JSON 结构不被破坏）；
 *   - `authorization=Bearer xxx`（**整个** `Bearer <token>` 都被替换——
 *     只替换 `Bearer` 会把真正的 token 留在外面）。
 *
 * 值的边界取到空白 / 逗号 / 分号 / 右花括号为止，避免把后续正常文本一起吃掉；
 * 但 `Bearer ` 是个例外（它的值本来就带空格）。
 *
 * `(?!//)` 是必需的：`secret://scope/id/name` 里的 `secret` **本身**就在
 * 脱敏名单上，而 `secret` 后面跟的是 `://`——不排除掉的话，
 * 第一步的"部分打码"会被第二步的"完全替换"整个吃掉（scope 与 id 一起丢）。
 */
function applyKeyValueMask(text: string, redactFields: readonly string[]): string {
  if (redactFields.length === 0) {
    return text;
  }
  let masked = text;
  for (const field of redactFields) {
    if (field.length === 0) {
      continue;
    }
    const pattern = new RegExp(
      `(\\b${escapeRegExp(field)}\\b["']?\\s*[=:]\\s*)(?!//)("([^"]*)"|'([^']*)'|Bearer\\s+[^\\s,;}]+|[^\\s,;}]+)`,
      "gi",
    );
    masked = masked.replace(
      pattern,
      (_match, prefix: string, _quoted: string, dq: string, sq: string) => {
        if (dq !== undefined) {
          return `${prefix}"${REDACTED}"`;
        }
        if (sq !== undefined) {
          return `${prefix}'${REDACTED}'`;
        }
        return `${prefix}${REDACTED}`;
      },
    );
  }
  return masked;
}

/** 正则元字符转义（脱敏名单是配置项，不能当正则直接拼）。 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
