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
// | 场景                 | 场景键             | executor              | 依赖端点                                             | 里程碑 |
// | -------------------- | ------------------ | --------------------- | ---------------------------------------------------- | ------ |
// | 注册链路端到端       | `m1_register`      | ramping-vus           | POST .../agents/register                             | M1-1   |
// | Manifest 校验（干跑）| `m1_manifest`      | ramping-vus           | POST .../agents/register（dry_run=true）             | M1-1   |
// | 目录读（列表 / 详情）| `m1_read`          | ramping-vus           | GET .../agents 、 GET .../agents/{agent_id}           | M1 读  |
// | 稳态读（调用记录）   | `steady_read`      | constant-arrival-rate | GET .../calls                                        | M2     |
// | 稳态调用             | `steady_invoke`    | constant-arrival-rate | POST .../agents/{agent_id}/invoke                    | M2-1   |
// | 稳态对照段           | `steady_baseline`  | constant-arrival-rate | POST .../agents/{agent_id}/invoke                    | M5-3   |
// | 稳态负载段           | `steady_load`      | constant-arrival-rate | POST .../agents/{agent_id}/invoke                    | M5-3   |
// | 平台路由开销         | `steady_route_overhead` | constant-arrival-rate | POST .../agents/{agent_id}/invoke                | M2-2   |
//
// **稳态为什么用 `constant-arrival-rate`**：稳态的定义是"**恒定到达率**"，
// 而不是"恒定并发"——`ramping-vus` 逼近的 VU 数会因为单请求变慢而**掉下去**，
// 到达率跟着塌掉，测出来的是"并发受限"而不是"稳态负载"。
// `constant-arrival-rate` 无论后端多慢都按设定速率发请求，队列在客户端侧堆积，
// 延迟曲线的形状才是稳态该有的形状。
//
// **两段式（`steady_baseline` + `steady_load`）**：M5-3 / RL-06 的判据是
// "p99 相对**基线**劣化不超过 20%"，而"基线"必须与负载段**同机同配置同时段**测出来，
// 否则跨机器的数字没有可比性。所以 `steady_load` 用 `startTime` 排在对照段之后，
// 两次都打进同一个 `summary.json`，由 `handleSummary` 算出 `steady_degradation`，
// 再由 `apps/api/test/live/capacity.live-check.ts` 断言劣化 ≤ 20%。
//
// ## 多租户
//
// 单租户压测**测不出 M5-1（租户隔离）**，也**测不出 M5-3 的真实容量形状**：
// 预发档的数据集是"20 租户 / 500 智能体 / 10 能力"（capacity-testing §9.2），
// 单租户脚本根本到不了这个规模。
// 因此脚本支持 `K6_TENANTS`（内联 JSON）或 `K6_TENANTS_FILE`（JSON 文件路径）：
//
//   K6_TENANTS='[{"project_id":"prj_a","agent_id":"agt_a","token":"...","capability":"review_contract"}]'
//
// 每个租户元素可含 `project_id` / `agent_id` / `token` / `capability` / `agent_base_url`；
// 缺省项回落到单租户形式的同名环境变量。
// 租户轮转按**迭代号取模**（`__ITER % 租户数`），每个 VU 都按序轮完所有租户。

import http from "k6/http";
import { check, sleep, fail } from "k6";
import { open } from "k6/experimental/fs";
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

// 稳态段（constant-arrival-rate）的规模参数。
//
// `rate` 是**每秒到达的迭代数**（timeUnit=1s），不是并发数；
// `preAllocatedVUs` / `maxVUs` 是 k6 预分配的 VU 池，决定"后端变慢时队列能堆多深"。
const STEADY_RATE = Number(__ENV.K6_STEADY_RATE || 50);
const STEADY_DURATION = __ENV.K6_STEADY_DURATION || "15m";
const STEADY_PREALLOCATED_VUS = Number(__ENV.K6_STEADY_PREALLOCATED_VUS || 50);
const STEADY_MAX_VUS = Number(__ENV.K6_STEADY_MAX_VUS || 200);

// 对照段（baseline）：低到达率，作为"劣化"的比较基准。
const BASELINE_RATE = Number(__ENV.K6_BASELINE_RATE || 5);
const BASELINE_DURATION = __ENV.K6_BASELINE_DURATION || "2m";
// 负载段（load）：目标到达率；`startTime` 让它排在对照段之后。
const LOAD_RATE = Number(__ENV.K6_LOAD_RATE || STEADY_RATE);
const LOAD_DURATION = __ENV.K6_LOAD_DURATION || STEADY_DURATION;
const LOAD_START = __ENV.K6_LOAD_START || "2m";

// p99 相对基线的**最大允许劣化**（M5-3 / RL-06）。
const MAX_DEGRADATION_PCT = Number(__ENV.K6_MAX_DEGRADATION_PCT || 20);

// ------------------------------------------------------------------ 租户

/**
 * 一条租户上下文。
 *
 * `token` 是该租户的访问令牌；`capability` 是该租户下用于调用的能力名。
 */
function makeTenant(source) {
  return {
    project_id: source.project_id || source.projectId || PROJECT_ID,
    agent_id: source.agent_id || source.agentId || AGENT_ID,
    token: source.token || TOKEN,
    capability: source.capability || CAPABILITY,
    agent_base_url: source.agent_base_url || source.agentBaseUrl || AGENT_BASE_URL,
  };
}

/**
 * 读一个文本文件（**异步**）。
 *
 * ## 为什么用 `k6/experimental/fs` 而不是 `k6/fs`
 *
 * k6 v2.x 的官方镜像**不再自带 `k6/fs` 这个扩展**：`import { open } from "k6/fs"`
 * 会在**依赖预置阶段**直接失败——
 *
 * ```
 * level=error msg="Failed to provision a k6 binary with required dependencies."
 * error="invalid build parameters: unknown dependency : k6/fs"
 * ```
 *
 * 容器里没有网络去自动下载扩展，于是脚本**一行都没跑**就退出了（退出码 107）。
 * `k6/experimental/fs` 是**镜像自带的**，可以直接用。
 *
 * ## 为什么是异步的
 *
 * `open()` 返回的是 **Promise**，而且**只能在 Init 上下文调用**
 * （也就是模块顶层，不能在 VU 函数里）。所以读文件的动作必须
 * 配合 k6 支持的**顶层 await** 放在模块顶层完成。
 *
 * ## 为什么不能靠 `JSON.parse(file)`
 *
 * `open()` 的返回值是个**文件对象**（`{path, read, seek, stat}`），
 * 直接 `JSON.parse` 会把它转成字符串 `"[object Object]"`——
 * 报出来的错是"invalid character 'o'"，跟"文件内容不是 JSON"毫无关系，
 * 排查时极易误判。这里显式 `stat()` 取长度 → `read()` 取字节 → 解码成文本。
 */
async function readTextFile(path) {
  const file = await open(path);
  const stat = await file.stat();
  const buffer = new Uint8Array(stat.size);
  await file.read(buffer);
  return new TextDecoder().decode(buffer);
}

/**
 * 解析多租户数据集。
 *
 * 优先级：`K6_TENANTS_FILE`（JSON 文件） > `K6_TENANTS`（内联 JSON） > 单租户。
 *
 * 解析失败**必须 fail 掉**：数据集没读对却照常跑，压出来的是"单租户数字"，
 * 而报告里写着"多租户"——那比不跑更危险。
 */
async function resolveTenants() {
  const inline = __ENV.K6_TENANTS;
  const file = __ENV.K6_TENANTS_FILE;
  let raw = "";
  if (file) {
    try {
      raw = await readTextFile(file);
    } catch (error) {
      fail("读取 K6_TENANTS_FILE 失败：" + file + " —— " + String(error));
    }
  } else if (inline) {
    raw = inline;
  } else {
    return [makeTenant({})];
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    fail("租户数据集不是合法 JSON —— " + String(error));
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    fail("租户数据集必须是非空数组");
  }
  return parsed.map(makeTenant);
}

const TENANTS = await resolveTenants();

/**
 * 按迭代号轮转租户。
 *
 * `__ITER` 在每个 VU 内独立计数，取模后**每个 VU 都会按序轮完全部租户**——
 * 因此各租户承载的流量是等分的，不依赖 VU 数量与租户数的整除关系。
 */
function tenantAt(iteration) {
  return TENANTS[iteration % TENANTS.length];
}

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
const steadyReadErrors = new Rate("visor_steady_read_errors");
const steadyReadCalls = new Counter("visor_steady_read_calls");
const steadyReadDuration = new Trend("visor_steady_read_duration", true);
const steadyInvokeErrors = new Rate("visor_steady_invoke_errors");
const steadyInvokeCalls = new Counter("visor_steady_invoke_calls");
const steadyInvokeDuration = new Trend("visor_steady_invoke_duration", true);
// 对照段 / 负载段**各用一套指标**：两段的样本混在一个 Trend 里就分不出 p99 了。
const baselineErrors = new Rate("visor_steady_baseline_errors");
const baselineCalls = new Counter("visor_steady_baseline_calls");
/** 对照段的**成功**次数（流水对账要用，不能从错误率反推——浮点会失真）。 */
const baselineOkCalls = new Counter("visor_steady_baseline_success_calls");
/**
 * 对照段的**传输层**失败次数（`status === 0`：连不上 / 超时 / 连接被重置）。
 *
 * **为什么必须单独计数**：这类请求**根本没到达平台**——
 * 平台既没处理它、也没拒绝它、更不会有流水。
 * 把它算进"错误率"会污染 RL-03 的口径，把它算进"落库差额"会污染 M2-9 的口径。
 * 三类失败必须分开数：
 *   - **传输失败**（本计数器）：请求没到平台 → 属于**可用性**（RL-03 / RL-07）；
 *   - **平台拒绝**（非 2xx 且带包络）：平台明确拒了 → 属于**限流 / 配额 / 校验**；
 *   - **成功**：平台处理了 → 必然要有流水。
 */
const baselineTransportErrors = new Counter("visor_steady_baseline_transport_errors");
const baselineDuration = new Trend("visor_steady_baseline_duration", true);
const loadErrors = new Rate("visor_steady_load_errors");
const loadCalls = new Counter("visor_steady_load_calls");
/** 负载段的**成功**次数（流水对账要用）。 */
const loadOkCalls = new Counter("visor_steady_load_success_calls");
/** 负载段的**传输层**失败次数（见 `baselineTransportErrors` 的说明）。 */
const loadTransportErrors = new Counter("visor_steady_load_transport_errors");
const loadDuration = new Trend("visor_steady_load_duration", true);
// 平台路由开销（M2-2 / C-152）：「网关入站 → 转发出去」的差值，
// 从**响应头** `X-Platform-Route-Overhead-Ms` 取数——
// 这个窗口**不含**智能体自身耗时，所以它就是**平台自己的开销**。
const routeOverheadErrors = new Rate("visor_route_overhead_errors");
const routeOverheadCalls = new Counter("visor_route_overhead_calls");
const routeOverheadDuration = new Trend("visor_route_overhead_ms", true);

/**
 * 每个 VU 只打印**第一条**失败样本。
 *
 * 压测里一次失败会重复上千次，全打会把 k6 的 stdout 淹掉——
 * 而失败样本恰恰是最需要看到的那一条（状态码 + 响应体前几百字）。
 */
let failureLogged = false;

/**
 * 对照段单独一条失败日志。
 *
 * 失败日志是"**全局一条**"的（见上），而对照段与负载段是**两个独立场景**——
 * 失败全落在对照段时，负载段的全局标志位可能还没被置上，
 * 于是对照段的失败样本一条都看不到。给对照段单独一条。
 */
let baselineFailureLogged = false;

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

/**
 * 构造请求头。
 *
 * `token` 是**按租户**取的——多租户数据集里每个租户的令牌不同，
 * 共用一枚令牌会让"跨租户隔离"这条结论完全失去意义。
 */
function commonHeaders(extra, token) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
    traceparent: newTraceparent(),
  };
  const bearer = token === undefined ? TOKEN : token;
  if (bearer) {
    headers.Authorization = "Bearer " + bearer;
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
 *
 * Manifest 里的 `project_id` 必须与**该租户**一致：跨租户的 Manifest 会被
 * 项目归属校验顶回来（`30003`），那样测的就不是时延而是错误率了。
 */
function buildManifest(agentName, tenant) {
  const projectId = tenant.project_id;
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
      project_id: projectId,
      environment: ENVIRONMENT,
    },
    runtime: {
      // 协议**必须**与 base_url 的 scheme 一致（Manifest 规则 R-07）。
      // 写死 "https" 会让 http 端点的智能体在注册时被 20001 顶回来——
      // 所以这里从 base_url 推导，而不是两处各写各的。
      protocol: tenant.agent_base_url.indexOf("https://") === 0 ? "https" : "http",
      contract_mode: "native",
      base_url: tenant.agent_base_url,
      invoke_path: "/v1/invoke",
      health_path: "/v1/health",
      streaming: false,
      async_task: false,
      timeout_ms: 30000,
    },
    auth: {
      type: "api_key",
      header: "X-Agent-Key",
      secret_ref: "secret://project/" + projectId + "/k6_agent_key",
    },
    capabilities: [
      {
        name: tenant.capability,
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
 * 取**平台路由开销**响应头（M2-2 / C-152）。
 *
 * 头名做**大小写无关**查找：k6 的 `response.headers` 键名规范化方式
 * 在不同版本间有过变化（小写 / 首字母大写），写死一种就可能在某次
 * k6 升级后**静默取不到**——而取不到时脚本仍然跑得动，只是**没有样本**，
 * 报告里 p99 是空的，看起来像没超。
 *
 * @returns 毫秒数；头缺失或不是合法数字时返回 `null`（= 未测量）。
 */
function routeOverheadHeader(response) {
  const headers = response.headers || {};
  for (const key in headers) {
    if (key.toLowerCase() !== "x-platform-route-overhead-ms") {
      continue;
    }
    const raw = headers[key];
    const value = Number(Array.isArray(raw) ? raw[0] : raw);
    return Number.isFinite(value) ? value : null;
  }
  return null;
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
  const tenant = TENANTS[0];
  const manifest = buildManifest(uniqueAgentName("k6-setup"), tenant);
  const response = http.post(
    BASE_URL + "/v1/projects/" + tenant.project_id + "/agents/register",
    JSON.stringify({ manifest: manifest }),
    {
      headers: commonHeaders({ "Idempotency-Key": newIdempotencyKey("setup") }, tenant.token),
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
    tenantIndex: 0,
  };
}

export function teardown(data) {
  if (!data || !data.agentId) {
    return;
  }
  const tenant = TENANTS[data.tenantIndex || 0];
  // 目录删除是软删除（DELETE .../agents/{agent_id}），幂等。
  const response = http.del(
    BASE_URL + "/v1/projects/" + tenant.project_id + "/agents/" + data.agentId,
    null,
    {
      headers: commonHeaders({}, tenant.token),
      tags: { name: "teardown_delete", scenario: "teardown" },
    },
  );
  check(response, { "teardown delete 2xx": (r) => r.status >= 200 && r.status < 300 });
}

// ------------------------------------------------------------------ M1-1：注册链路端到端

export function m1Register() {
  const tenant = tenantAt(currentIter());
  const manifest = buildManifest(uniqueAgentName("k6-reg"), tenant);
  const response = http.post(
    BASE_URL + "/v1/projects/" + tenant.project_id + "/agents/register",
    JSON.stringify({ manifest: manifest }),
    {
      headers: commonHeaders({ "Idempotency-Key": newIdempotencyKey("reg") }, tenant.token),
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
  const tenant = tenantAt(currentIter());
  const manifest = buildManifest(uniqueAgentName("k6-manifest"), tenant);
  const response = http.post(
    BASE_URL + "/v1/projects/" + tenant.project_id + "/agents/register",
    JSON.stringify({ manifest: manifest, dry_run: true }),
    {
      headers: commonHeaders({ "Idempotency-Key": newIdempotencyKey("manifest") }, tenant.token),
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
  const tenant = tenantAt(currentIter());
  const agentId = (data && data.agentId) || tenant.agent_id;

  const listResponse = http.get(
    BASE_URL + "/v1/projects/" + tenant.project_id + "/agents?page=1&page_size=20",
    {
      headers: commonHeaders({}, tenant.token),
      tags: { name: "list_agents", scenario: "m1_read" },
    },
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

  const detailResponse = http.get(
    BASE_URL + "/v1/projects/" + tenant.project_id + "/agents/" + agentId,
    {
      headers: commonHeaders({}, tenant.token),
      tags: { name: "get_agent", scenario: "m1_read" },
    },
  );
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

// ------------------------------------------------------------------ M2：稳态读（调用记录）

/**
 * 稳态读 `listCalls`：`GET /v1/projects/{project_id}/calls`。
 *
 * 这是**读侧**的稳态负载（capacity-testing §7 的"稳态读 listCalls"行）：
 * 20 并发、p99 < 200 ms、错误率 < 0.5%。
 */
export function steadyRead() {
  const tenant = tenantAt(currentIter());
  const response = http.get(
    BASE_URL +
      "/v1/projects/" +
      tenant.project_id +
      "/calls?agent_id=" +
      encodeURIComponent(tenant.agent_id) +
      "&page=1&page_size=20",
    {
      headers: commonHeaders({}, tenant.token),
      tags: { name: "list_calls", scenario: "steady_read" },
    },
  );
  const ok = check(response, {
    "listCalls 200": (r) => r.status === 200,
    "listCalls 包络 code 为 0": (r) => isEnvelopeOk(r),
  });
  steadyReadErrors.add(!ok);
  steadyReadCalls.add(1);
  steadyReadDuration.add(response.timings.duration);
  if (!ok && !failureLogged) {
    failureLogged = true;
    console.log(
      "STEADY-READ-FAIL status=" + response.status + " body=" + String(response.body).slice(0, 300),
    );
  }
}

// ------------------------------------------------------------------ M2：稳态调用

/**
 * 稳态调用 `invokeAgent`：`POST /v1/projects/{project_id}/agents/{agent_id}/invoke`。
 *
 * 这是 M2-1 的口径（同步调用端到端 p99 < 500 ms）。
 */
export function steadyInvoke() {
  const tenant = tenantAt(currentIter());
  const payload = JSON.stringify({
    capability: tenant.capability,
    input: { text: "k6 压测请求 " + randomHex(8) },
  });
  const response = http.post(
    BASE_URL + "/v1/projects/" + tenant.project_id + "/agents/" + tenant.agent_id + "/invoke",
    payload,
    {
      headers: commonHeaders({ "Idempotency-Key": newIdempotencyKey("inv") }, tenant.token),
      tags: { name: "invoke", scenario: "steady_invoke" },
    },
  );
  const ok = check(response, {
    "invoke 200": (r) => r.status === 200,
    "invoke 包络 code 为 0": (r) => isEnvelopeOk(r),
  });
  steadyInvokeErrors.add(!ok);
  steadyInvokeCalls.add(1);
  steadyInvokeDuration.add(response.timings.duration);
  if (!ok && !failureLogged) {
    failureLogged = true;
    console.log(
      "INVOKE-FAIL status=" + response.status + " body=" + String(response.body).slice(0, 300),
    );
  }
}

// ------------------------------------------------------------------ M5-3：对照段 / 负载段

/**
 * 对照段：低到达率的稳态调用，用来给负载段当**基线**。
 *
 * 与负载段的**唯一**差别是到达率——同一批租户、同一批能力、同一个脚本，
 * 跑在同一台机器上、同一段时间内。这样劣化百分比才有意义。
 */
export function steadyBaseline() {
  const tenant = tenantAt(currentIter());
  const payload = JSON.stringify({
    capability: tenant.capability,
    input: { text: "k6 基线请求 " + randomHex(8) },
  });
  const response = http.post(
    BASE_URL + "/v1/projects/" + tenant.project_id + "/agents/" + tenant.agent_id + "/invoke",
    payload,
    {
      headers: commonHeaders({ "Idempotency-Key": newIdempotencyKey("base") }, tenant.token),
      tags: { name: "invoke_baseline", scenario: "steady_baseline" },
    },
  );
  const ok = check(response, {
    "baseline invoke 200": (r) => r.status === 200,
    "baseline invoke 包络 code 为 0": (r) => isEnvelopeOk(r),
  });
  baselineErrors.add(!ok);
  baselineCalls.add(1);
  if (ok) {
    baselineOkCalls.add(1);
  }
  if (response.status === 0) {
    // 传输层失败：请求没到达平台（见 `baselineTransportErrors` 的说明）。
    baselineTransportErrors.add(1);
  }
  baselineDuration.add(response.timings.duration);
  if (!ok && !baselineFailureLogged) {
    // **对照段也必须打失败日志**。
    //
    // 只在负载段打的话，一旦失败集中在对照段（这恰恰是"基线被污染"的典型形态），
    // 报告里就只剩一个"错误率 3.17%"，没有任何线索说明**为什么**失败。
    baselineFailureLogged = true;
    console.log(
      "BASELINE-FAIL status=" + response.status + " body=" + String(response.body).slice(0, 300),
    );
  }
}

/**
 * 负载段：目标到达率的稳态调用。
 *
 * 它的 p99 与对照段的 p99 之比，就是 M5-3 / RL-06 的"劣化"。
 */
export function steadyLoad() {
  const tenant = tenantAt(currentIter());
  const payload = JSON.stringify({
    capability: tenant.capability,
    input: { text: "k6 负载请求 " + randomHex(8) },
  });
  const response = http.post(
    BASE_URL + "/v1/projects/" + tenant.project_id + "/agents/" + tenant.agent_id + "/invoke",
    payload,
    {
      headers: commonHeaders({ "Idempotency-Key": newIdempotencyKey("load") }, tenant.token),
      tags: { name: "invoke_load", scenario: "steady_load" },
    },
  );
  const ok = check(response, {
    "load invoke 200": (r) => r.status === 200,
    "load invoke 包络 code 为 0": (r) => isEnvelopeOk(r),
  });
  loadErrors.add(!ok);
  loadCalls.add(1);
  if (ok) {
    loadOkCalls.add(1);
  }
  if (response.status === 0) {
    // 传输层失败：请求没到达平台（见 `baselineTransportErrors` 的说明）。
    loadTransportErrors.add(1);
  }
  loadDuration.add(response.timings.duration);
  if (!ok && !failureLogged) {
    failureLogged = true;
    console.log(
      "LOAD-FAIL status=" + response.status + " body=" + String(response.body).slice(0, 300),
    );
  }
}

// ------------------------------------------------------------------ M2-2：平台路由开销

/**
 * 平台路由开销（M2-2 / C-152）。
 *
 * 它与 `steady_invoke` 打**同一个端点**，但**量的东西不同**：
 *   - `steady_invoke` 量的是**端到端**（含智能体自身耗时），判 M2-1；
 *   - 这里量的是**平台路由开销**——响应头 `X-Platform-Route-Overhead-Ms`
 *     里那个「网关入站 → 转发出去」的差值，判 M2-2。
 *
 * 两条指标**共用同一个载体**（同一次调用），才谈得上
 * 「路由开销比端到端小一个数量级」这种互相印证的话。
 */
export function steadyRouteOverhead() {
  const tenant = tenantAt(currentIter());
  const payload = JSON.stringify({
    capability: tenant.capability,
    input: { text: "k6 路由开销请求 " + randomHex(8) },
  });
  const response = http.post(
    BASE_URL + "/v1/projects/" + tenant.project_id + "/agents/" + tenant.agent_id + "/invoke",
    payload,
    {
      headers: commonHeaders({ "Idempotency-Key": newIdempotencyKey("ovh") }, tenant.token),
      tags: { name: "invoke_overhead", scenario: "steady_route_overhead" },
    },
  );
  const overhead = routeOverheadHeader(response);
  const ok = check(response, {
    "overhead invoke 200": (r) => r.status === 200,
    "overhead invoke 包络 code 为 0": (r) => isEnvelopeOk(r),
    // **缺头 = 未测量**：没有样本的 p99 是空的，看着像"没超"，实则**没测过**。
    "overhead invoke 带路由开销响应头": (r) => routeOverheadHeader(r) !== null,
  });
  routeOverheadErrors.add(!ok);
  routeOverheadCalls.add(1);
  if (overhead !== null) {
    routeOverheadDuration.add(overhead);
  }
  if (!ok && !failureLogged) {
    failureLogged = true;
    console.log(
      "OVERHEAD-FAIL status=" + response.status + " body=" + String(response.body).slice(0, 300),
    );
  }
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

// 稳态读：恒定到达率（§7 基线：p50<80 / p95<150 / p99<200 ms，错误率 < 0.5%）。
if (SCENARIO === "all" || SCENARIO === "steady_read") {
  scenarios.steady_read = {
    executor: "constant-arrival-rate",
    rate: STEADY_RATE,
    timeUnit: "1s",
    duration: STEADY_DURATION,
    preAllocatedVUs: STEADY_PREALLOCATED_VUS,
    maxVUs: STEADY_MAX_VUS,
    exec: "steadyRead",
    tags: { scenario: "steady_read" },
  };
}

// 稳态调用：恒定到达率（§7 基线：p50<200 / p95<400 / p99<500 ms，错误率 < 1%）。
if (SCENARIO === "all" || SCENARIO === "steady_invoke") {
  scenarios.steady_invoke = {
    executor: "constant-arrival-rate",
    rate: STEADY_RATE,
    timeUnit: "1s",
    duration: STEADY_DURATION,
    preAllocatedVUs: STEADY_PREALLOCATED_VUS,
    maxVUs: STEADY_MAX_VUS,
    exec: "steadyInvoke",
    tags: { scenario: "steady_invoke" },
  };
}

// 平台路由开销（M2-2）：恒定到达率，与稳态调用同规模。
if (SCENARIO === "all" || SCENARIO === "steady_route_overhead") {
  scenarios.steady_route_overhead = {
    executor: "constant-arrival-rate",
    rate: STEADY_RATE,
    timeUnit: "1s",
    duration: STEADY_DURATION,
    preAllocatedVUs: STEADY_PREALLOCATED_VUS,
    maxVUs: STEADY_MAX_VUS,
    exec: "steadyRouteOverhead",
    tags: { scenario: "steady_route_overhead" },
  };
}

// M5-3 两段式：`steady_pair` 一次跑完对照段与负载段（负载段排在对照段之后）。
if (SCENARIO === "steady_pair") {
  scenarios.steady_baseline = {
    executor: "constant-arrival-rate",
    rate: BASELINE_RATE,
    timeUnit: "1s",
    duration: BASELINE_DURATION,
    preAllocatedVUs: STEADY_PREALLOCATED_VUS,
    maxVUs: STEADY_MAX_VUS,
    exec: "steadyBaseline",
    tags: { scenario: "steady_baseline" },
  };
  scenarios.steady_load = {
    executor: "constant-arrival-rate",
    rate: LOAD_RATE,
    timeUnit: "1s",
    duration: LOAD_DURATION,
    preAllocatedVUs: STEADY_PREALLOCATED_VUS,
    maxVUs: STEADY_MAX_VUS,
    startTime: LOAD_START,
    exec: "steadyLoad",
    tags: { scenario: "steady_load" },
  };
}

// 单段模式：只跑对照段或只跑负载段（用于分段重跑）。
if (SCENARIO === "steady_baseline") {
  scenarios.steady_baseline = {
    executor: "constant-arrival-rate",
    rate: BASELINE_RATE,
    timeUnit: "1s",
    duration: BASELINE_DURATION,
    preAllocatedVUs: STEADY_PREALLOCATED_VUS,
    maxVUs: STEADY_MAX_VUS,
    exec: "steadyBaseline",
    tags: { scenario: "steady_baseline" },
  };
}

if (SCENARIO === "steady_load") {
  scenarios.steady_load = {
    executor: "constant-arrival-rate",
    rate: LOAD_RATE,
    timeUnit: "1s",
    duration: LOAD_DURATION,
    preAllocatedVUs: STEADY_PREALLOCATED_VUS,
    maxVUs: STEADY_MAX_VUS,
    exec: "steadyLoad",
    tags: { scenario: "steady_load" },
  };
}

// ------------------------------------------------------------------ 阈值（红线即阻塞发布）
//
// 阈值数字与 capacity-testing §7 的性能基线表**逐条对应**；
// `tools/contract-check/check_k6_script.py` 会把两边对着看，改了一边必须改另一边。

export const options = {
  scenarios: scenarios,
  thresholds: {
    // M1-1：注册链路端到端 p99 < 300ms、错误率 < 0.1%。
    "http_req_duration{scenario:m1_register}": ["p(95)<200", "p(99)<300"],
    visor_register_errors: ["rate<0.001"],
    // M1-2 端到端口径：干跑校验 p95 < 50ms / p99 < 100ms。
    "http_req_duration{scenario:m1_manifest}": ["p(95)<50", "p(99)<100"],
    visor_manifest_errors: ["rate<0.001"],
    // 目录读（列表 / 详情）：p95 < 60ms / p99 < 100ms、错误率 < 0.1%。
    "http_req_duration{scenario:m1_read}": ["p(95)<60", "p(99)<100"],
    visor_read_errors: ["rate<0.001"],
    // 稳态读 listCalls：p50 < 80 / p95 < 150 / p99 < 200 ms、错误率 < 0.5%。
    visor_steady_read_duration: ["p(50)<80", "p(95)<150", "p(99)<200"],
    visor_steady_read_errors: ["rate<0.005"],
    // 稳态调用 invokeAgent（M2-1）：p50 < 200 / p95 < 400 / p99 < 500 ms、错误率 < 1%。
    visor_steady_invoke_duration: ["p(50)<200", "p(95)<400", "p(99)<500"],
    visor_steady_invoke_errors: ["rate<0.01"],
    // 对照段 / 负载段：绝对上限与稳态调用一致（RL-01）。
    // **相对**劣化（≤ 20%）不是 k6 阈值能表达的（阈值只能比绝对值），
    // 由 handleSummary 算出 `steady_degradation` 后由 live-check 断言。
    visor_steady_baseline_duration: ["p(99)<500"],
    visor_steady_baseline_errors: ["rate<0.01"],
    visor_steady_load_duration: ["p(99)<500"],
    visor_steady_load_errors: ["rate<0.01"],
    // M2-2 平台路由开销（网关入站 → 转发出去的差值）：p99 < 50 ms。
    visor_route_overhead_ms: ["p(99)<50"],
    visor_route_overhead_errors: ["rate<0.01"],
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
  push("visor_steady_read_duration", "稳态读 listCalls", "ms", "visor_steady_read_calls");
  push("visor_steady_read_errors", "稳态读错误率", "ratio");
  push(
    "visor_steady_invoke_duration",
    "稳态调用 invokeAgent（稳态段）",
    "ms",
    "visor_steady_invoke_calls",
  );
  push("visor_steady_invoke_errors", "稳态调用错误率（稳态段）", "ratio");
  push("visor_steady_baseline_duration", "稳态对照段", "ms", "visor_steady_baseline_calls");
  push("visor_steady_baseline_errors", "稳态对照段错误率", "ratio");
  push("visor_steady_baseline_success_calls", "稳态对照段成功次数", "count");
  push("visor_steady_baseline_transport_errors", "稳态对照段传输层失败次数", "count");
  push("visor_steady_load_duration", "稳态负载段", "ms", "visor_steady_load_calls");
  push("visor_steady_load_errors", "稳态负载段错误率", "ratio");
  push("visor_steady_load_success_calls", "稳态负载段成功次数", "count");
  push("visor_steady_load_transport_errors", "稳态负载段传输层失败次数", "count");
  push("visor_route_overhead_ms", "平台路由开销（M2-2）", "ms", "visor_route_overhead_calls");
  push("visor_route_overhead_errors", "平台路由开销错误率", "ratio");
  push("http_req_duration", "全部 HTTP 请求", "ms");
  push("http_req_failed", "HTTP 失败率", "ratio");

  /**
   * 劣化对比（M5-3 / RL-06）。
   *
   * 只有**两段都跑过**才有对比意义——只跑了一段时输出 `null`，
   * 由调用方（live-check）判定"本次运行不构成劣化结论"。
   */
  const baselineMetric = metrics["visor_steady_baseline_duration"];
  const loadMetric = metrics["visor_steady_load_duration"];
  let degradation = null;
  if (baselineMetric && loadMetric) {
    const baselineP99 = baselineMetric.values["p(99)"];
    const loadP99 = loadMetric.values["p(99)"];
    if (baselineP99 !== undefined && loadP99 !== undefined && baselineP99 > 0) {
      const pct = ((loadP99 - baselineP99) / baselineP99) * 100;
      degradation = {
        baseline_p99_ms: baselineP99,
        load_p99_ms: loadP99,
        degradation_pct: Math.round(pct * 100) / 100,
        max_degradation_pct: MAX_DEGRADATION_PCT,
        passed: pct <= MAX_DEGRADATION_PCT,
      };
    }
  }

  const summary = {
    generated_at: new Date().toISOString(),
    base_url: BASE_URL,
    project_id: PROJECT_ID,
    scenario: SCENARIO,
    tenant_count: TENANTS.length,
    thresholds: data.options ? data.options.thresholds : {},
    metrics: rows,
    // 劣化对比：M5-3 / RL-06 的判定对象。
    steady_degradation: degradation,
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
      "租户数：" +
      TENANTS.length +
      "\n" +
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
      (degradation
        ? "\n稳态劣化（对照段 → 负载段 p99）：" +
          degradation.baseline_p99_ms +
          "ms → " +
          degradation.load_p99_ms +
          "ms = " +
          degradation.degradation_pct +
          "%（上限 " +
          MAX_DEGRADATION_PCT +
          "%，" +
          (degradation.passed ? "PASS" : "FAIL") +
          "）"
        : "\n稳态劣化：本次运行未同时包含对照段与负载段，无结论") +
      "\n报告：" +
      SUMMARY_PATH +
      "\n",
  };
}
