/**
 * 日志目录（领域层）测试：级别闭集 / LogQL 生成 / 脱敏管线。
 *
 * 覆盖的契约：
 *   - `docs/platform/observability.md` §5（观测属性字典）、§8（O-29：日志查询
 *     返回内容必须已按脱敏规则处理）；
 *   - `docs/security/data-retention-and-masking.md` §3.2（M-01 ~ M-06 完全替换、
 *     M-11 `secret_ref` 部分打码）、§3.3（DM-08 完全替换不留明文前后缀）、
 *     DM-09（`secret_ref` 只保留 scope + id）、DM-10（名单只增不减）；
 *   - `docs/contracts/openapi.yaml` 的 `getAgentLogs`（`level` 枚举闭集）。
 *
 * ## 为什么 LogQL 的过滤条件**必须**用管道语法
 *
 * Loki 的 **stream label**（索引标签）才能写在 `{…}` 选择器里；
 * 而平台关心的 `trace_id` / `level` / `event` 全都是**结构化元数据**，
 * 写进选择器会**匹配不到任何 stream**（实测返回 0 条）——
 * 结构化元数据的过滤**只能**写成管道：`{…} | agentvisor_level="info"`。
 *
 * 用例编号：TC-LOG-DOMAIN-1 ~ TC-LOG-DOMAIN-9。
 */

import {
  LOG_LEVELS,
  LOG_ATTRIBUTE_KEYS,
  REDACTED,
  buildLogQuery,
  maskLogAttributes,
  maskLogText,
  normalizeLogLevel,
} from "../../src/domain/observability/log-catalog";

const SCOPE = {
  tenant_id: "tn_AAAtenant0000000000000000",
  project_id: "prj_AAAproject000000000000",
  agent_id: "agt_AAAagent0000000000000000",
};

const DEFAULT_FIELDS = ["password", "secret", "token", "authorization", "x-agent-key", "cookie"];

describe("日志级别闭集", () => {
  it("闭集恰好四个（debug / info / warn / error）", () => {
    expect(LOG_LEVELS).toEqual(["debug", "info", "warn", "error"]);
  });

  it("normalizeLogLevel 接受闭集内的取值", () => {
    expect(normalizeLogLevel("debug")).toBe("debug");
    expect(normalizeLogLevel("info")).toBe("info");
    expect(normalizeLogLevel("warn")).toBe("warn");
    expect(normalizeLogLevel("error")).toBe("error");
  });

  it("闭集外的取值一律降级为 undefined（不猜、不近似匹配）", () => {
    expect(normalizeLogLevel("fatal")).toBeUndefined();
    expect(normalizeLogLevel("INFO")).toBeUndefined();
    expect(normalizeLogLevel("trace")).toBeUndefined();
    expect(normalizeLogLevel("")).toBeUndefined();
    expect(normalizeLogLevel(undefined)).toBeUndefined();
  });
});

describe("LogQL 生成", () => {
  it("选择器强制注入租户 / 项目 / 智能体三个索引标签", () => {
    const query = buildLogQuery(SCOPE, {});
    expect(query).toBe(
      '{agentvisor_tenant_id="tn_AAAtenant0000000000000000",' +
        ' agentvisor_project_id="prj_AAAproject000000000000",' +
        ' agentvisor_agent_id="agt_AAAagent0000000000000000"}',
    );
  });

  it("level 过滤走管道语法（结构化元数据不能写进选择器）", () => {
    const query = buildLogQuery(SCOPE, { level: "info" });
    expect(query).toContain('| agentvisor_level="info"');
    expect(query.startsWith("{")).toBe(true);
  });

  it("trace_id 过滤走管道语法", () => {
    const query = buildLogQuery(SCOPE, { trace_id: "tr_X0000000000000000000000000" });
    expect(query).toContain('| agentvisor_trace_id="tr_X0000000000000000000000000"');
  });

  it("level 与 trace_id 同时给时两个管道条件都在", () => {
    const query = buildLogQuery(SCOPE, { level: "error", trace_id: "tr_X" });
    expect(query).toContain('| agentvisor_level="error"');
    expect(query).toContain('| agentvisor_trace_id="tr_X"');
  });

  it("没有过滤条件时不产生任何管道", () => {
    expect(buildLogQuery(SCOPE, {})).not.toContain("|");
  });

  it("取值里的引号与反斜杠被转义（不构成 LogQL 注入）", () => {
    const query = buildLogQuery({ ...SCOPE, agent_id: 'ag"t\\evil' }, { trace_id: 'x" | drop' });
    expect(query).toContain('agentvisor_agent_id="ag\\"t\\\\evil"');
    expect(query).toContain('agentvisor_trace_id="x\\" | drop"');
  });

  it("属性键名与 Loki 实际落库的键逐字一致（点号被规范化成下划线）", () => {
    expect(LOG_ATTRIBUTE_KEYS.level).toBe("agentvisor_level");
    expect(LOG_ATTRIBUTE_KEYS.event).toBe("agentvisor_event");
    expect(LOG_ATTRIBUTE_KEYS.trace_id).toBe("agentvisor_trace_id");
    expect(LOG_ATTRIBUTE_KEYS.span_id).toBe("agentvisor_span_id");
    expect(LOG_ATTRIBUTE_KEYS.capability).toBe("agentvisor_capability");
  });
});

describe("日志正文脱敏（DM-08 / M-11 / DM-09 / SC-11）", () => {
  it("secret_ref 的 name 段被打码，scope 与 id 保留", () => {
    const masked = maskLogText(
      "读取密钥 secret://project/prj_X/openai_prod_key 失败",
      DEFAULT_FIELDS,
    );
    expect(masked).toContain("secret://project/prj_X/[REDACTED]");
    expect(masked).not.toContain("openai_prod_key");
  });

  it("secret_ref 的 scope 与 id 保留（DM-09：只保留 scope + id）", () => {
    const masked = maskLogText("secret://tenant/tn_X/my_key_name", DEFAULT_FIELDS);
    expect(masked).toBe("secret://tenant/tn_X/[REDACTED]");
  });

  it("key=value 形态的敏感字段值被完全替换", () => {
    const masked = maskLogText("password=hunter2 token=abc123", DEFAULT_FIELDS);
    expect(masked).not.toContain("hunter2");
    expect(masked).not.toContain("abc123");
    expect(masked).toContain(`password=${REDACTED}`);
    expect(masked).toContain(`token=${REDACTED}`);
  });

  it("JSON 形态的敏感字段值被完全替换且保留引号", () => {
    const masked = maskLogText('{"password":"hunter2","user":"alice"}', DEFAULT_FIELDS);
    expect(masked).not.toContain("hunter2");
    expect(masked).toContain(`"password":"${REDACTED}"`);
    expect(masked).toContain('"user":"alice"');
  });

  it("完全替换不留明文前后缀（DM-08）", () => {
    const masked = maskLogText("authorization=Bearer abcdefghijklmnop", DEFAULT_FIELDS);
    expect(masked).not.toContain("abcdefghijklmnop");
    expect(masked).not.toContain("Bearer");
  });

  it("匹配大小写不敏感", () => {
    const masked = maskLogText("Password=Hunter2", DEFAULT_FIELDS);
    expect(masked).not.toContain("Hunter2");
  });

  it("不在名单里的字段不动", () => {
    const masked = maskLogText("user=alice request_id=req_ABC", DEFAULT_FIELDS);
    expect(masked).toBe("user=alice request_id=req_ABC");
  });

  it("名单可扩展（DM-10：名单只增不减）", () => {
    const masked = maskLogText("api_key=sk-live-123", [...DEFAULT_FIELDS, "api_key"]);
    expect(masked).not.toContain("sk-live-123");
  });

  it("没有敏感内容时原样返回", () => {
    const text = "处理请求完成，耗时 12ms";
    expect(maskLogText(text, DEFAULT_FIELDS)).toBe(text);
  });
});

describe("日志属性脱敏", () => {
  it("字段名命中名单 → 值完全替换", () => {
    const masked = maskLogAttributes({ password: "hunter2", user: "alice" }, DEFAULT_FIELDS);
    expect(masked["password"]).toBe(REDACTED);
    expect(masked["user"]).toBe("alice");
  });

  it("字段名命中名单时大小写不敏感", () => {
    const masked = maskLogAttributes({ Authorization: "Bearer x" }, DEFAULT_FIELDS);
    expect(masked["Authorization"]).toBe(REDACTED);
  });

  it("secret_ref 字段走部分打码（M-11），不是完全替换", () => {
    const masked = maskLogAttributes(
      { secret_ref: "secret://platform/kek_1/openai_prod_key" },
      DEFAULT_FIELDS,
    );
    expect(masked["secret_ref"]).toBe("secret://platform/kek_1/[REDACTED]");
  });

  it("普通字段的值里嵌了 secret_ref 也会被打码", () => {
    const masked = maskLogAttributes(
      { detail: "使用 secret://project/prj_X/qq_key 读取" },
      DEFAULT_FIELDS,
    );
    expect(masked["detail"]).not.toContain("qq_key");
  });

  it("普通字段的值里嵌了敏感 key=value 也会被打码", () => {
    const masked = maskLogAttributes({ detail: "token=abc123" }, DEFAULT_FIELDS);
    expect(masked["detail"]).toBe(`token=${REDACTED}`);
  });

  it("空名单时只做 secret_ref 打码（名单为空不代表不做部分打码）", () => {
    const masked = maskLogAttributes({ secret_ref: "secret://tenant/tn_X/k" }, []);
    expect(masked["secret_ref"]).toBe("secret://tenant/tn_X/[REDACTED]");
  });
});
