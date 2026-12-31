# capacity/ —— M1 容量基线的可执行产物

本目录是 [容量与压测规范](../docs/engineering/capacity-testing.md) 的**可执行部分**。
规范说"应该怎么压"，这里说"压的时候敲哪条命令、产出什么文件"。

| 文件                                        | 作用                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------- |
| `k6-agentvisor.js`                          | k6 压测脚本（真源：capacity-testing §6；被调端点契约：`docs/contracts/openapi.yaml`） |
| `results/`                                  | 压测产物（`summary-*.json` / `verdict.json` / `report.md`），**不入版本库**           |
| `apps/api/test/live/capacity.live-check.ts` | 全自动实测脚本（在本目录之外，属于 API 的 live 用例）                                 |

---

## 1. 两种用法

### 1.1 全自动实测（推荐，本地一条命令出结论）

```bash
pnpm exec tsx apps/api/test/live/capacity.live-check.ts
```

它会自己把"环境"全部拉起来，**不需要**手工准备数据库、JWT、mock 智能体：

1. 起 **PostgreSQL 16** 容器（`postgres:16-alpine`），灌 `docs/data/database-ddl.sql`；
2. 播种一个租户（项目 / 环境 `dev` / `project_owner` 成员）；
3. 起**本地 JWKS 服务**（RS256）并签一枚真实 JWT；
4. 起一个**本地 mock 智能体**（`GET /v1/health` → 200），让注册的健康探测能过；
5. 把**构建产物** `apps/api/dist/main.js` 作为子进程拉起来
   （VR-03：`tsx` 不发 `emitDecoratorMetadata`，NestJS 的 DI 在 tsx 下会坏，只能用构建产物）；
6. **进程内**测 Manifest 校验器（M1-2 的真口径）；
7. 在 Docker 里跑 k6，三个场景**各自单独跑**（并发跑会把注册场景的时延和读场景的负载搅在一起）；
8. **多租户播种**（3 租户 × 5 智能体，每租户**独立令牌**，每智能体一条自持出向凭证）
   - **预热**（逐个智能体预热一次，冷启动开销不计入测量窗口）；
9. 跑 k6 的**稳态两段式**（对照段 + 负载段），产出 p99 相对劣化结论；
10. 逐条判定，产出 `results/verdict.json` 与 `results/report.md`，有断言失败即**退出码非 0**。

**断言是三态的**：`PASS` / `FAIL` / `SKIP`。

| 态     | 含义                 | 什么时候出现                                              |
| ------ | -------------------- | --------------------------------------------------------- |
| `PASS` | 达标                 | 断言成立                                                  |
| `FAIL` | **平台**不达标       | 断言不成立                                                |
| `SKIP` | **这一轮判不出结论** | 显式前置条件不成立（目前只有 `CAP-LIVE-19` 压测主机余量） |

`SKIP` **不等于 PASS**，也**不等于 FAIL**——它表示"这一轮的证据不足"。
退出码只看 `FAIL`：`SKIP` 不影响退出码，但会在报告顶部**显眼**地列出编号与原因。

> **为什么要有第三态**：压测主机的内存被占满、系统在换页时，
> 时延数字反映的是**主机**而不是平台。
> 写成 FAIL 是冤枉平台，写成 PASS 是自欺欺人。
> 所以先设一个**显式前置条件**（主机余量），前提不成立就不给结论。

**前置条件**：本机 Docker 可用，且 `postgres:16-alpine` 与 `grafana/k6:latest` **已在本地**
（脚本不主动拉镜像——拉镜像会把"跑一次压测"变成"下载几百兆"）。
脚本会**自己先构建一遍工作区**（`pnpm build`），保证测的是当前源码的产物：
压测量的是二进制，拿一份过期二进制去测，测出来的数字证明不了现在的实现行。

**前置条件**（除 Docker 与镜像外）：

- **Redis 真实可达**（`redis-cli ping` 通过）——限流计数要打 Redis，
  Redis 不可达时限流会抛错，可能导致全灭（CT-P-07）；
- **压测主机有余量**：空闲物理内存 ≥ 15%、CPU 占用 ≤ 75%。
  不满足时 `CAP-LIVE-19` 判 `SKIP`，连带时延类结论也判 `SKIP`（见下）。

**时长旋钮**（用于快速迭代；正式留档用默认值）：

```bash
# 只跑 30 秒 + 30 秒的两段式（快速迭代用，约 4 分钟出结论）
CAPACITY_STEADY_BASELINE_DURATION=30s CAPACITY_STEADY_LOAD_DURATION=30s CAPACITY_STEADY_LOAD_START=30s   pnpm exec tsx apps/api/test/live/capacity.live-check.ts
```

跳过构建（已经构建过、只想重跑压测）：

```bash
CAPACITY_SKIP_BUILD=1 pnpm exec tsx apps/api/test/live/capacity.live-check.ts
```

也可以通过门禁脚本跑（**需要显式打开**——单次完整实测约 **12 分钟**，
且要求本机已有 `grafana/k6:latest` 镜像）：

```bash
AGENTVISOR_RUN_CAPACITY=1 bash tools/contract-check/run_all_gates.sh
```

不加 `AGENTVISOR_RUN_CAPACITY=1` 时，这一项会被**跳过**（会打印"跳过 L-16 容量实测"）——
门禁脚本的其余项不受影响。

### 1.2 手工对**已有**环境跑 k6

用于预发档压测（验收级），此时环境是现成的：

```bash
docker run --rm \
  -v "$PWD/capacity:/scripts" \
  -w /scripts \
  -e K6_BASE_URL=http://host.docker.internal:8080 \
  -e K6_PROJECT_ID="$PROJECT_ID" \
  -e K6_TOKEN="$TOKEN" \
  -e K6_ENVIRONMENT=dev \
  -e K6_AGENT_BASE_URL=https://agents.internal.example.com \
  -e K6_SCENARIO=m1_register \
  -e K6_SUMMARY_TREND_STATS='p(50),p(95),p(99),min,avg,max' \
  grafana/k6:latest run /scripts/k6-agentvisor.js
```

宿主机上直接跑 k6 也行（把 `docker run` 换成 `k6 run`，环境变量用 `--env KEY=VALUE` 传）：

```bash
k6 run \
  --env K6_BASE_URL=http://localhost:8080 \
  --env K6_PROJECT_ID="$PROJECT_ID" \
  --env K6_TOKEN="$TOKEN" \
  --env K6_SCENARIO=m1_read \
  --env K6_SUMMARY_TREND_STATS='p(50),p(95),p(99),min,avg,max' \
  capacity/k6-agentvisor.js
```

> **Windows / Git Bash 注意**：手敲 `docker run -w /scripts` 时，MSYS 会把 `/scripts` 翻译成
> `C:/Program Files/Git/scripts`，报"working directory is invalid"。
> 加 `MSYS_NO_PATHCONV=1` 即可。脚本内部用 Node 的 `spawn`（不经 shell），不受影响。

### 1.3 静态自检（秒级，默认门禁）

```bash
python tools/contract-check/check_k6_script.py
```

它不跑压测，只对着看三样东西：

- 文档 §6.2 的**场景表**与脚本里实际定义的场景（逐项一致）；
- 文档 §6.1 的 `K6_SCENARIO` **取值**与脚本里能被选中的场景（双向）；
- 脚本的**阈值**与文档 §7 的**性能基线表**（只比两边都有的分位数）；
- 稳态场景有没有用 `constant-arrival-rate`、多租户能力有没有真的接上请求、
  脚本调用的每个端点在 `openapi.yaml` 里在不在、脚本有没有写过时的"端点未落地"注释。

**为什么它默认跑**：上面这些漂移**全都不会让 k6 报错**——
文档写了个脚本里没有的场景，照着配 `K6_SCENARIO` 会"跑了一个空场景还显示成功"；
阈值和基线表各说各话，红线按哪边算取决于你刚好打开的是哪个文件。
这类问题只能靠机器对着看。它是门禁里的 **KT-1~KT-8** 项（秒级、不需要 Docker）。

---

## 2. 场景与样本口径

| 场景键            | executor                | 依赖端点                                        | 对应基线    | 口径                                                     |
| ----------------- | ----------------------- | ----------------------------------------------- | ----------- | -------------------------------------------------------- |
| `m1_register`     | `ramping-vus`           | `POST .../agents/register`                      | **M1-1**    | 注册链路端到端（含认证、落库、健康探测、签发 Agent Key） |
| `m1_manifest`     | `ramping-vus`           | `POST .../agents/register`（`dry_run=true`）    | M1-2 端到端 | HTTP 层的校验成本（含认证与网络往返）                    |
| `m1_read`         | `ramping-vus`           | `GET .../agents` 、 `GET .../agents/{agent_id}` | §7 建议值   | 智能体目录读（列表 / 详情）                              |
| `steady_read`     | `constant-arrival-rate` | `GET .../calls`                                 | §7 稳态读   | 调用记录列表的读侧稳态时延                               |
| `steady_invoke`   | `constant-arrival-rate` | `POST .../agents/{agent_id}/invoke`             | **M2-1**    | 同步调用端到端稳态时延                                   |
| `steady_baseline` | `constant-arrival-rate` | `POST .../agents/{agent_id}/invoke`             | **M5-3**    | 稳态**对照段**，劣化基线                                 |
| `steady_load`     | `constant-arrival-rate` | `POST .../agents/{agent_id}/invoke`             | **M5-3**    | 稳态**负载段**，劣化被测对象                             |

`K6_SCENARIO=steady_pair` 一次跑完对照段 + 负载段（负载段用 `startTime` 排在对照段之后），
产出 `summary.json` 里的 `steady_degradation`（劣化百分比）。

**M1-2 的真口径不是端到端**。里程碑说的"Manifest 校验耗时"指的是**校验器**的耗时，
不含认证与网络往返——所以它在全自动脚本里是**进程内**测的（2000 次采样 + 200 次预热），
端到端那一行只作参考。

**稳态为什么用 `constant-arrival-rate`**：稳态是"恒定**到达率**"，不是"恒定并发"。
`ramping-vus` 逼近并发数，后端一变慢实际到达率就塌，测不出稳态的队列行为。

---

## 3. 环境变量（k6 脚本自己的，与平台运行时变量无关）

| 变量                                                  | 说明                                                      | 默认值                                |
| ----------------------------------------------------- | --------------------------------------------------------- | ------------------------------------- |
| `K6_BASE_URL`                                         | 平台基础地址                                              | `http://localhost:8080`               |
| `K6_PROJECT_ID`                                       | 压测项目 ID                                               | 占位 `prj_000…`                       |
| `K6_AGENT_ID`                                         | 稳态调用使用的智能体 ID                                   | 占位 `agt_000…`                       |
| `K6_TOKEN`                                            | 访问令牌（`Authorization: Bearer`）                       | 空                                    |
| `K6_ENVIRONMENT`                                      | 注册时使用的环境名                                        | `dev`                                 |
| `K6_CAPABILITY`                                       | 调用的能力名                                              | `review_contract`                     |
| `K6_AGENT_BASE_URL`                                   | 压测用 mock 智能体地址                                    | `https://agents.internal.example.com` |
| `K6_SCENARIO`                                         | 场景选择（见 §2）                                         | `all`                                 |
| `K6_TENANTS`                                          | 多租户数据集（内联 JSON 数组）                            | 空（退化为单租户）                    |
| `K6_TENANTS_FILE`                                     | 多租户数据集的 JSON 文件路径                              | 空（优先级高于 `K6_TENANTS`）         |
| `K6_STEADY_RATE` / `K6_STEADY_DURATION`               | 稳态段的到达率与时长                                      | `50` / `15m`                          |
| `K6_STEADY_PREALLOCATED_VUS` / `K6_STEADY_MAX_VUS`    | 稳态段 VU 池                                              | `50` / `200`                          |
| `K6_BASELINE_RATE` / `K6_BASELINE_DURATION`           | 对照段规模                                                | `5` / `2m`                            |
| `K6_LOAD_RATE` / `K6_LOAD_DURATION` / `K6_LOAD_START` | 负载段规模与开始时刻                                      | 同稳态段 / `2m`                       |
| `K6_MAX_DEGRADATION_PCT`                              | p99 相对基线的最大允许劣化                                | `20`                                  |
| `K6_BASELINE_SUCCESS_CALLS` 等计数                    | k6 自动产出：成功次数 / 传输层失败次数（见 §5 的第 9 条） | 自动                                  |
| `K6_SUMMARY_PATH`                                     | 报告落盘路径（相对 k6 工作目录）                          | `results/summary.json`                |
| `K6_SUMMARY_TREND_STATS`                              | **必须显式点名**，否则拿不到 p99                          | k6 默认只有 `p(90)` / `p(95)`         |
| `K6_REGISTER_VUS` / `K6_REGISTER_DURATION`            | 注册场景规模                                              | `10` / `1m`                           |
| `K6_MANIFEST_VUS` / `K6_MANIFEST_DURATION`            | 校验场景规模                                              | `10` / `1m`                           |
| `K6_READ_VUS` / `K6_READ_DURATION`                    | 读场景规模                                                | `20` / `1m`                           |

**多租户数据集**（JSON 数组，每个元素一个租户上下文）：

```json
[
  {
    "project_id": "prj_...",
    "agent_id": "agt_...",
    "token": "eyJ...",
    "capability": "review_contract"
  }
]
```

租户轮转按 `__ITER % 租户数`——每个 VU 都按序轮完全部租户，流量等分。
**每个租户必须持有自己的令牌**（CP-12）：共用一枚令牌时平台的隔离路径根本没被走到。

---

## 4. 产物

| 产物                     | 内容                                                      |
| ------------------------ | --------------------------------------------------------- |
| `results/summary-*.json` | 每个场景一份：归一化指标行 + k6 原始指标（`raw_metrics`） |
| `results/verdict.json`   | 全自动实测的结论（判定项 + 用例 + 失败现场日志）          |
| `results/live-run.log`   | 实测过程的结构化日志（每条断言一行）                      |
| `results/report.md`      | 人读的报告（判定项表格 + 用例表 + 失败现场）              |

`results/` 是**产物目录**，不纳入版本库；需要留档时随发布单编号归档
（见 capacity-testing §9.3）。

---

## 5. 踩过的坑（改脚本前先读这一节）

1. **k6 的 Trend 没有 `count`，中位数键是 `med`，默认也没有 `p(99)`。**
   `metric.values` 里只有 `avg` / `min` / `med` / `max` / `p(90)` / `p(95)`。
   样本数要用**配对的 Counter** 单独记；p99 必须显式点名
   `K6_SUMMARY_TREND_STATS`（或 `--summary-trend-stats`）。
   —— 第一轮实测三个指标全是 `null`，就是因为按"想当然"的键名去取。

2. **`__VU` / `__ITER` 只在 VU 上下文里有定义。**
   `setup()` / `teardown()` 跑在 **init 上下文**，直接引用 `__ITER` 会抛 `ReferenceError`，
   整个压测以 "script exception" 收场、**一条样本都采不到**。必须用 `typeof` 兜住。

3. **压测工具不能阻塞自己的依赖宿主。**
   用 `spawnSync` 跑 k6 会**阻塞本进程的事件循环**——而本进程正是 mock 智能体与 JWKS
   服务的宿主。一旦被阻塞，注册链路里的健康探测就**打不通**（探测超时 → `20008` → 503），
   压测采到的全是失败样本。报错是"健康检查失败"，看着像业务问题，其实是工具掐死了自己的依赖。

4. **不要用 mtime 判断"构建产物是不是新的"。**
   `turbo` 的缓存命中会把产物**原样还原**，还原出来的文件 mtime 是**缓存里那份**的时间戳，
   可能比源码旧——用它判断会得出"构建过期"的错误结论。turbo 的缓存键是**内容哈希**，
   命中即意味着产物内容与当前源码一致，所以"自己构建一次"是唯一可靠的做法。

5. **唯一名要够随机。** `agents` 表有 `UNIQUE(tenant_id, lower(name))`，
   重名会被 409 / `20005` 顶回来——压测会变成"重名冲突率"的测量，而不是时延的测量。

6. **"失败率 50%" 是不可行动的结论——必须按端点拆开。**
   k6 的 `http_req_failed` 只告诉你"有一半请求失败了"，
   **不告诉你是哪个端点**。第一轮实测就是这个形态：目录读端点 100% 报 500，
   而报告里只写着"目录读失败率 50%"。
   现在的做法：给每个端点**配一个独立的失败计数器**
   （`visor_read_list_errors` / `visor_read_detail_errors`），
   再加一条**直连诊断**（`CAP-LIVE-11`：直接打一次列表、一次详情，看 HTTP 码与包络 `code`）。
   —— "列表挂了"和"详情挂了"是两个完全不同的 bug。

7. **时延数字会漂，别把结论绑在某一个数字上。**
   argon2id 是纯 CPU 负载，同一台机器的多次运行之间 p99 波动可达 **±20%**。
   所以报告里的判定要写成"**瓶颈在哪一段**"而不是"p99 等于某个数"。

8. **对照段之前必须先预热，否则劣化结论是假绿。**
   冷启动开销会落在对照段的头几秒，把对照段的 p99 顶高——
   于是负载段反而"更快"，劣化算成**负数**（实测 −51.44%），
   RL-06 的判定变成**假绿**。加上预热之后，同一份代码的劣化变成 **+69.75%**：
   **真信号**。预热必须在拍**基线快照**（`callsBefore`）**之前**做完。

9. **传输层失败要单独数，不能混进流水完整率。**
   `response.status === 0` 表示请求**没到平台**（拨号超时 / 连接被重置）。
   它属于**可用性**（RL-03 / RL-07），不属于**流水完整率**（RL-09）。
   把两者混在一起，会把一个网络问题报成平台的数据完整性缺陷。
   k6 侧用 `visor_steady_*_transport_errors` 单独计数，
   对账口径改成"**落库数 == 成功数** 且 **平台提前拒绝 == 0**"。

10. **`k6/fs` 在 `grafana/k6:latest` 里没有。**
    脚本 import `k6/fs` 会直接退出（`unknown dependency : k6/fs`，退出码 **107**），
    **而且旧 `summary.json` 还在磁盘上**——"文件存在"被误判成"这轮跑过了"。
    用 `k6/experimental/fs`：它是**异步**的、**只能在 Init 上下文**用，
    `open()` 返回 Promise，要 `await file.stat()` / `await file.read(buffer)` + `TextDecoder`，
    且必须放在**顶层 `await`**。

11. **k6 模块级的 `let` 是每个 VU 一份。**
    想做"只打印第一次失败"这种全局标志，模块级变量做不到——
    每个 VU 都有自己的 init 上下文副本，标志会**每个 VU 各触发一次**。

---

## 6. 与基线表的对应

| 基线     | 定义                          | 判定方式                                                |
| -------- | ----------------------------- | ------------------------------------------------------- |
| **M1-1** | 注册链路端到端 p99 < 300 ms   | k6 `m1_register` 场景的 `p(99)`                         |
| **M1-2** | Manifest 校验耗时 p99 < 50 ms | **进程内** `validateManifest` 的 `p(99)`（2000 次采样） |

基线数字的**真源**是 [capacity-testing.md §7](../docs/engineering/capacity-testing.md)；
全自动脚本从那份文档里**解析**基线，解析不出来直接硬失败——
"文档改了、脚本没改"必须**显形**，而不是变成一份悄悄过期的判定。
