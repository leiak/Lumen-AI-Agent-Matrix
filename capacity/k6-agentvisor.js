// AgentVisor —— k6 压测脚本
//
// 真源：docs/engineering/capacity-testing.md §6（k6 场景骨架）/ §7（性能基线表）/ §8（性能红线）
// 契约：docs/contracts/openapi.yaml（被调端点的路径与请求体）
//
// 用法（本地）:
//
//   k6 run --env K6_BASE_URL=http://localhost:8080 \
//          --env K6_PROJECT_ID=prj_... \
//          --env K6_TOKEN="$JWT" \
//          --env K6_SCENARIO=m1_register \
//          capacity/k6-agentvisor.js
//
// 用法（容器内，见 capacity/README.md）:
//
//   docker run --rm -v "$PWD/capacity:/scripts" \
//     -e K6_BASE_URL=http://host.docker.internal:8080 ... \
//     grafana/k6:latest run /scripts/k6-agentvisor.js
//
// ## 场景与"当前是否可跑"
//
// | 场景                 | 场景键            | 依赖端点                                              | 里程碑 |
// | -------------------- | ----------------- | ----------------------------------------------------- | ------ |
// | 注册链路端到端       | `m1_register`     | POST .../agents/register                              | M1-1   |
// | Manifest 校验（干跑）| `m1_manifest`     | POST .../agents/register（dry_run=true）              | M1-1   |
// | 目录读（列表 / 详情）| `m1_read`         | GET .../agents 、 GET .../agents/{agent_id}            | M1 读  |
// | 稳态读（调用记录）   | `steady_read`     | GET .../calls                                        | **M2** |
// | 稳态调用             | `steady_invoke`   | POST .../agents/{agent_id}/invoke                    | **M2** |
//
// `steady_read` / `steady_invoke` 依赖 **M2 尚未实现**的端点，默认**不启用**（见 `K6_SCENARIO`）。
// 它们保留在同一个文件里，是为了让 M2 落地后 CI 档**不用改脚本**就能跑起来。

import http from "k6/http";
import { check, sleep, fail } from "k6";
import { Counter, Rate, Trend } from "k6/metrics";

// ------------------------------------------------------------------ 配置

const BASE_URL = __ENV.K6_BASE_URL || "http://localhost:8080";
const PROJECT_ID = __ENV.K6_PROJECT_ID || "prj_00000000000000000000000000";
const AGENT_ID = __ENV.K6_AGENT_ID || "agt_00000000000000000000000000";
const TOKEN = __ENV.K6_TOKEN || "";
const ENVIRONMENT = __ENV.K6_ENVIRONMENT || "dev";
const CAPABILITY = __ENV.K6_CAPABILITY || "review_contract";
const AGENT_BASE_URL = __ENV.K6_AGENT_BASE_URL || "https://agents.internal.example.com";
const SCENARIO = __ENV.K6_SCENARIO || "all";
// 报告落盘路径（相对工作目录）。压测脚本一次只跑一个场景时，用它把各场景的
// 报告分开存，避免后一个场景覆盖前一个场景的数字。
const SUMMARY_PATH = __ENV.K6_SUMMARY_PATH || "results/summary.json";

// 压测规模（默认取"本地档"——capacity-testing §9.2）。
const REGISTER_VUS = Number(__ENV.K6_REGISTER_VUS || 10);
const REGISTER_DURATION = __ENV.K6_REGISTER_DURATION || "1m";
const READ_VUS = Number(__ENV.K6_READ_VUS || 20);
const READ_DURATION = __ENV.K6_READ_DURATION || "1m";
const MANIFEST_VUS = Number(__ENV.K6_MANIFEST_VUS || 10);
const MANIFEST_DURATION = __ENV.K6_MANIFEST_DURATION || "1m";

// ------------------------------------------------------------------ 指标

const registerErrors = new Rate("visor_register_errors");
const registerCalls = new Counter("visor_register_calls");
const registerDuration = new Trend("visor_register_duration", true);
const manifestErrors = new Rate("visor_manifest_errors");
const manifestCalls = new Counter("visor_manifest_calls");
const manifestDuration = new Trend("visor_manifest_duration", true);
const readListDuration = new Trend("visor_read_list_duration", true);
const readListCalls = new Counter("visor_read_list_calls");
const readListErrors = new Counter("visor_read_list_errors");
const readDetailDuration = new Trend("visor_read_detail_duration", true);
const readDetailCalls = new Counter("visor_read_detail_calls");
const readDetailErrors = new Counter("visor_read_detail_errors");
const readErrors = new Rate("visor_read_errors");
const invokeErrors = new Rate("visor_invoke_errors");
const invokeDuration = new Trend("visor_invoke_duration", true);

/**
 * 每个 VU 只打印**第一条**失败样本。
 *
 * 压测里一次失败会重复上千次，全打会把 k6 的 stdout 淹掉——
 * 而失败样本恰恰是最需要看到的那一条（状态码 + 响应体前几百字）。
 */
let failureLogged = false;

// ------------------------------------------------------------------ 工具

function randomHex(len) {
  const chars = "0123456789abcdef";
  let out = "";
  for (let i = 0; i < len; i += 1) {
    out += chars.charAt(Math.floor(Math.random() * 16));
  }
  return out;
}

function newTraceparent() {
  return "00-" + randomHex(32) + "-" + randomHex(16) + "-01";
}

function newIdempotencyKey(prefix) {
  return prefix + "-" + randomHex(32);
}

function commonHeaders(extra) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
    traceparent: newTraceparent(),
  };
  if (TOKEN) {
    headers.Authorization = "Bearer " + TOKEN;
  }
  for (const key in extra) {
    if (Object.prototype.hasOwnProperty.call(extra, key)) {
      headers[key] = extra[key];
    }
  }
  return headers;
}

/**
 * 造一份**合法**的 Manifest。
 *
 * 名称必须**全局唯一**：`agents` 表有 `UNIQUE(tenant_id, lower(name))`——
 * 重名会被 409/20005 顶回来，把压测变成"重名冲突率"的测量而不是"时延"的测量。
 */
function buildManifest(agentName) {
  return {
    schema_version: "1.1",
    agent: {
      name: agentName,
      display_name: "k6 压测智能体",
      type: "llm_agent",
      version: "1.0.0",
      description: "k6 容量测试用智能体。",
    },
    project: {
      project_id: PROJECT_ID,
      environment: ENVIRONMENT,
    },
    runtime: {
      // 协议**必须**与 base_url 的 scheme 一致（Manifest 规则 R-07）。
      // 写死 "https" 会让 http 端点的智能体在注册时被 20001 顶回来——
      // 所以这里从 base_url 推导，而不是两处各写各的。
      protocol: AGENT_BASE_URL.indexOf("https://") === 0 ? "https" : "http",
      contract_mode: "native",
      base_url: AGENT_BASE_URL,
      invoke_path: "/v1/invoke",
      health_path: "/v1/health",
      streaming: false,
      async_task: false,
      timeout_ms: 30000,
    },
    auth: {
      type: "api_key",
      header: "X-Agent-Key",
      secret_ref: "secret://project/" + PROJECT_ID + "/k6_agent_key",
    },
    capabilities: [
      {
        name: CAPABILITY,
        description: "压测用能力。",
        input_schema: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
          additionalProperties: false,
        },
        output_schema: {
          type: "object",
          properties: { ok: { type: "boolean" } },
          required: ["ok"],
          additionalProperties: false,
        },
        supports_stream: false,
        supports_async: false,
      },
    ],
    resources: {
      max_concurrency: 200,
      rate_limit_qps: 2000,
    },
    observability: {
      log_report: false,
      metrics_report: false,
      trace_propagation: true,
    },
    health: {
      heartbeat_interval_sec: 30,
      offline_timeout_sec: 90,
    },
  };
}

function safeJson(response) {
  try {
    return response.json();
  } catch {
    return null;
  }
}

function isEnvelopeOk(response) {
  const body = safeJson(response);
  return body !== null && body.code === 0;
}

/**
 * 当前 VU 号。
 *
 * `__VU` / `__ITER` 是 k6 注入的**全局量**，但只在 **VU 上下文**里保证有定义；
 * 在 **init 上下文**（`setup()` / `teardown()` 就在这里跑）里 `__ITER` 是
 * `undefined`——**直接引用会抛 `ReferenceError`**，整个压测会以
 * "script exception" 收场且一条样本都采不到。所以必须用 `typeof` 兜住。
 */
function currentVu() {
  return typeof __VU === "undefined" ? 0 : __VU;
}

/** 当前迭代号（init 上下文里没有定义，按 0 处理）。 */
function currentIter() {
  return typeof __ITER === "undefined" ? 0 : __ITER;
}

/** 唯一名：VU 号 + 迭代号 + 随机段（保证跨 VU、跨迭代都不重名）。 */
function uniqueAgentName(prefix) {
  return prefix + "-v" + currentVu() + "-i" + currentIter() + "-" + randomHex(6);
}

// ------------------------------------------------------------------ setup / teardown

/**
 * `setup` 注册**一个**智能体，供只读场景使用。
 *
 * 注册成功与否**不影响**只读场景的可信度：读场景的真实数据由被压系统自己产生，
 * 这里只是保证"列表不为空、详情可取"。
 */
export function setup() {
  const manifest = buildManifest(uniqueAgentName("k6-setup"));
  const response = http.post(
    BASE_URL + "/v1/projects/" + PROJECT_ID + "/agents/register",
    JSON.stringify({ manifest: manifest }),
    {
      headers: commonHeaders({ "Idempotency-Key": newIdempotencyKey("setup") }),
      tags: { name: "register", scenario: "setup" },
    },
  );
  const body = safeJson(response);
  if (!body || !body.data || !body.data.agent_id) {
    fail("setup 注册失败：HTTP " + response.status + " body=" + response.body);
  }
  return {
    agentId: body.data.agent_id,
    versionId: body.data.version_id,
    deploymentId: body.data.deployment_id,
  };
}

export function teardown(data) {
  if (!data || !data.agentId) {
    return;
  }
  // 目录删除是软删除（DELETE .../agents/{agent_id}），幂等。
  const response = http.del(
    BASE_URL + "/v1/projects/" + PROJECT_ID + "/agents/" + data.agentId,
    null,
    {
      headers: commonHeaders({}),
      tags: { name: "teardown_delete", scenario: "teardown" },
    },
  );
  check(response, { "teardown delete 2xx": (r) => r.status >= 200 && r.status < 300 });
}

// ------------------------------------------------------------------ M1-1：注册链路端到端

export function m1Register() {
  const manifest = buildManifest(uniqueAgentName("k6-reg"));
  const response = http.post(
    BASE_URL + "/v1/projects/" + PROJECT_ID + "/agents/register",
    JSON.stringify({ manifest: manifest }),
    {
      headers: commonHeaders({ "Idempotency-Key": newIdempotencyKey("reg") }),
      tags: { name: "register", scenario: "m1_register" },
    },
  );
  const ok = check(response, {
    "register 返回 200/201": (r) => r.status === 200 || r.status === 201,
    "register 包络 code 为 0": (r) => isEnvelopeOk(r),
  });
  registerErrors.add(!ok);
  registerCalls.add(1);
  registerDuration.add(response.timings.duration);
  sleep(0.2);
}

/**
 * M1-2 的**端到端**口径：`dry_run=true` 只做校验、不落库。
 *
 * 这是"校验"在 HTTP 层的真实成本（含认证 + 路由 + 控制器 + 校验器）。
 * **校验器自身**的耗时由 `apps/api/test/live/capacity.live-check.ts` **进程内**测量——
 * 因为端到端数字里含认证与网络往返，不是里程碑 M1-2 说的"校验器耗时"。
 */
export function m1Manifest() {
  const manifest = buildManifest(uniqueAgentName("k6-manifest"));
  const response = http.post(
    BASE_URL + "/v1/projects/" + PROJECT_ID + "/agents/register",
    JSON.stringify({ manifest: manifest, dry_run: true }),
    {
      headers: commonHeaders({ "Idempotency-Key": newIdempotencyKey("manifest") }),
      tags: { name: "manifest_dry_run", scenario: "m1_manifest" },
    },
  );
  const ok = check(response, {
    "dry_run 返回 200": (r) => r.status === 200,
    "dry_run 校验通过": (r) => {
      const body = safeJson(r);
      return body !== null && body.code === 0 && body.data && body.data.valid === true;
    },
  });
  manifestErrors.add(!ok);
  manifestCalls.add(1);
  manifestDuration.add(response.timings.duration);
  if (!ok && !failureLogged) {
    failureLogged = true;
    console.log(
      "MANIFEST-FAIL status=" + response.status + " body=" + String(response.body).slice(0, 300),
    );
  }
  sleep(0.2);
}

// ------------------------------------------------------------------ M1：目录读

export function m1Read(data) {
  const agentId = (data && data.agentId) || AGENT_ID;

  const listResponse = http.get(
    BASE_URL + "/v1/projects/" + PROJECT_ID + "/agents?page=1&page_size=20",
    { headers: commonHeaders({}), tags: { name: "list_agents", scenario: "m1_read" } },
  );
  const listOk = check(listResponse, {
    "目录列表 200": (r) => r.status === 200,
    "目录列表包络 code 为 0": (r) => isEnvelopeOk(r),
  });
  readListDuration.add(listResponse.timings.duration);
  readListCalls.add(1);
  if (!listOk) {
    readListErrors.add(1);
    if (!failureLogged) {
      failureLogged = true;
      console.log(
        "READ-FAIL list status=" +
          listResponse.status +
          " body=" +
          String(listResponse.body).slice(0, 300),
      );
    }
  }

  const detailResponse = http.get(BASE_URL + "/v1/projects/" + PROJECT_ID + "/agents/" + agentId, {
    headers: commonHeaders({}),
    tags: { name: "get_agent", scenario: "m1_read" },
  });
  const detailOk = check(detailResponse, {
    "目录详情 200": (r) => r.status === 200,
    "目录详情包络 code 为 0": (r) => isEnvelopeOk(r),
  });
  readDetailDuration.add(detailResponse.timings.duration);
  readDetailCalls.add(1);
  if (!detailOk) {
    readDetailErrors.add(1);
    if (!failureLogged) {
      failureLogged = true;
      console.log(
        "READ-FAIL detail status=" +
          detailResponse.status +
          " body=" +
          String(detailResponse.body).slice(0, 300),
      );
    }
  }

  readErrors.add(!listOk || !detailOk);
  sleep(0.2);
}

// ------------------------------------------------------------------ M2 场景（端点未落地，默认不启用）

export function steadyInvoke() {
  const payload = JSON.stringify({
    capability: CAPABILITY,
    input: { text: "k6 压测请求 " + randomHex(8) },
  });
  const response = http.post(
    BASE_URL + "/v1/projects/" + PROJECT_ID + "/agents/" + AGENT_ID + "/invoke",
    payload,
    {
      headers: commonHeaders({ "Idempotency-Key": newIdempotencyKey("inv") }),
      tags: { name: "invoke", scenario: "steady_invoke" },
    },
  );
  const ok = check(response, {
    "invoke 200": (r) => r.status === 200,
    "invoke 包络 code 为 0": (r) => isEnvelopeOk(r),
  });
  invokeErrors.add(!ok);
  invokeDuration.add(response.timings.duration);
  sleep(0.2);
}

// ------------------------------------------------------------------ 场景编排

const scenarios = {};

if (SCENARIO === "all" || SCENARIO === "m1_register") {
  scenarios.m1_register = {
    executor: "ramping-vus",
    startVUs: 0,
    stages: [
      { duration: "10s", target: REGISTER_VUS },
      { duration: REGISTER_DURATION, target: REGISTER_VUS },
      { duration: "10s", target: 0 },
    ],
    exec: "m1Register",
    tags: { scenario: "m1_register" },
  };
}

if (SCENARIO === "all" || SCENARIO === "m1_manifest") {
  scenarios.m1_manifest = {
    executor: "ramping-vus",
    startVUs: 0,
    stages: [
      { duration: "10s", target: MANIFEST_VUS },
      { duration: MANIFEST_DURATION, target: MANIFEST_VUS },
      { duration: "10s", target: 0 },
    ],
    exec: "m1Manifest",
    tags: { scenario: "m1_manifest" },
  };
}

if (SCENARIO === "all" || SCENARIO === "m1_read") {
  scenarios.m1_read = {
    executor: "ramping-vus",
    startVUs: 0,
    stages: [
      { duration: "10s", target: READ_VUS },
      { duration: READ_DURATION, target: READ_VUS },
      { duration: "10s", target: 0 },
    ],
    exec: "m1Read",
    tags: { scenario: "m1_read" },
  };
}

// M2 端点未落地：只在显式点名时启用（`K6_SCENARIO=steady_invoke`）。
if (SCENARIO === "steady_invoke") {
  scenarios.steady_invoke = {
    executor: "ramping-vus",
    startVUs: 0,
    stages: [
      { duration: "10s", target: 50 },
      { duration: "15m", target: 50 },
      { duration: "10s", target: 0 },
    ],
    exec: "steadyInvoke",
    tags: { scenario: "steady_invoke" },
  };
}

// ------------------------------------------------------------------ 阈值（红线即阻塞发布）

export const options = {
  scenarios: scenarios,
  thresholds: {
    // M1-1：注册链路端到端 p99 < 300ms。
    "http_req_duration{scenario:m1_register}": ["p(95)<200", "p(99)<300"],
    visor_register_errors: ["rate<0.01"],
    // M1-2 端到端口径：干跑校验。
    "http_req_duration{scenario:m1_manifest}": ["p(95)<50", "p(99)<100"],
    visor_manifest_errors: ["rate<0.01"],
    // 目录读：列表 / 详情。
    "http_req_duration{scenario:m1_read}": ["p(95)<150", "p(99)<300"],
    visor_read_errors: ["rate<0.01"],
    // M2（端点未落地时不产生样本，阈值自然不触发）。
    "http_req_duration{scenario:steady_invoke}": ["p(50)<200", "p(95)<400", "p(99)<500"],
    visor_invoke_errors: ["rate<0.01"],
  },
};

// ------------------------------------------------------------------ 报告

export function handleSummary(data) {
  const metrics = data.metrics;
  const rows = [];

  /**
   * 取一行指标。
   *
   * k6 的 `values` 结构有三条**必须记住**的规矩（踩过一次就记住了）：
   *   ① **Trend 没有 `count`**——样本数得用配对的 **Counter** 单独记；
   *   ② 中位数的键是 **`med`**，不是 `p(50)`——`p(50)` 只有在
   *      `--summary-trend-stats` / `K6_SUMMARY_TREND_STATS` 显式点名时才会出现；
   *   ③ `p(99)` **不在** k6 的默认统计里，默认只有 `p(90)` / `p(95)`——
   *      不显式点名就永远拿不到 p99，而 p99 恰恰是里程碑基线的判定口径。
   *
   * 所以：`count` 从配对 Counter 取，p50 兼容 `p(50)` 与 `med`，
   * p99 依赖外部显式点名（见 capacity/README.md）。
   */
  function push(name, label, unit, countMetric) {
    const metric = metrics[name];
    if (!metric) {
      return;
    }
    const values = metric.values || {};
    const counter = countMetric ? metrics[countMetric] : undefined;
    const counterValues = counter ? counter.values || {} : {};
    rows.push({
      metric: name,
      label: label,
      count:
        counterValues.count !== undefined
          ? counterValues.count
          : values.count === undefined
            ? null
            : values.count,
      p50:
        values["p(50)"] !== undefined
          ? values["p(50)"]
          : values.med === undefined
            ? null
            : values.med,
      p95: values["p(95)"] === undefined ? null : values["p(95)"],
      p99: values["p(99)"] === undefined ? null : values["p(99)"],
      max: values.max === undefined ? null : values.max,
      avg: values.avg === undefined ? null : values.avg,
      rate: values.rate === undefined ? null : values.rate,
      unit: unit,
    });
  }

  push("visor_register_duration", "注册链路端到端（M1-1）", "ms", "visor_register_calls");
  push("visor_register_errors", "注册错误率（M1-1）", "ratio");
  push(
    "visor_manifest_duration",
    "Manifest 校验端到端（M1-2 端到端口径）",
    "ms",
    "visor_manifest_calls",
  );
  push("visor_manifest_errors", "Manifest 校验错误率", "ratio");
  push("visor_read_list_duration", "目录列表", "ms", "visor_read_list_calls");
  push("visor_read_detail_duration", "目录详情", "ms", "visor_read_detail_calls");
  push("visor_read_errors", "目录读错误率", "ratio");
  push("visor_read_list_errors", "目录列表失败次数", "count");
  push("visor_read_detail_errors", "目录详情失败次数", "count");
  push("http_req_duration", "全部 HTTP 请求", "ms");
  push("http_req_failed", "HTTP 失败率", "ratio");

  const summary = {
    generated_at: new Date().toISOString(),
    base_url: BASE_URL,
    project_id: PROJECT_ID,
    scenario: SCENARIO,
    thresholds: data.options ? data.options.thresholds : {},
    metrics: rows,
    // 原始指标：k6 自己算出来的统计量，排查口径问题时用它对账。
    raw_metrics: metrics,
    checks: data.metrics
      ? Object.keys(data.metrics)
          .filter((k) => k.indexOf("checks.") === 0)
          .map((k) => ({
            name: k,
            passes: data.metrics[k].values.passes,
            fails: data.metrics[k].values.fails,
            rate: data.metrics[k].values.rate,
          }))
      : [],
  };

  return {
    [SUMMARY_PATH]: JSON.stringify(summary, null, 2),
    stdout:
      "\n=== 压测汇总 ===\n" +
      rows
        .map(function (r) {
          return (
            r.label +
            ": p50=" +
            r.p50 +
            " p95=" +
            r.p95 +
            " p99=" +
            r.p99 +
            " count=" +
            r.count +
            (r.rate === null ? "" : " rate=" + r.rate)
          );
        })
        .join("\n") +
      "\n报告：" +
      SUMMARY_PATH +
      "\n",
  };
}
