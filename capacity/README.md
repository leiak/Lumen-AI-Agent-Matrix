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
8. 逐条判定，产出 `results/verdict.json` 与 `results/report.md`，有断言失败即**退出码非 0**。

**前置条件**：本机 Docker 可用，且 `postgres:16-alpine` 与 `grafana/k6:latest` **已在本地**
（脚本不主动拉镜像——拉镜像会把"跑一次压测"变成"下载几百兆"）。
脚本会**自己先构建一遍工作区**（`pnpm build`），保证测的是当前源码的产物：
压测量的是二进制，拿一份过期二进制去测，测出来的数字证明不了现在的实现行。

跳过构建（已经构建过、只想重跑压测）：

```bash
CAPACITY_SKIP_BUILD=1 pnpm exec tsx apps/api/test/live/capacity.live-check.ts
```

也可以通过门禁脚本跑（**需要显式打开**——它耗时 ~4 分钟，且要求本机已有 `grafana/k6:latest` 镜像）：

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

---

## 2. 场景与样本口径

| 场景键          | 依赖端点                                        | 对应基线    | 口径                                                     |
| --------------- | ----------------------------------------------- | ----------- | -------------------------------------------------------- |
| `m1_register`   | `POST .../agents/register`                      | **M1-1**    | 注册链路端到端（含认证、落库、健康探测、签发 Agent Key） |
| `m1_manifest`   | `POST .../agents/register`（`dry_run=true`）    | M1-2 端到端 | HTTP 层的校验成本（含认证与网络往返）                    |
| `m1_read`       | `GET .../agents` 、 `GET .../agents/{agent_id}` | §7 建议值   | 智能体目录读（列表 / 详情）                              |
| `steady_invoke` | `POST .../agents/{agent_id}/invoke`             | **M2-1**    | **M2 端点未落地**，默认不启用                            |

**M1-2 的真口径不是端到端**。里程碑说的"Manifest 校验耗时"指的是**校验器**的耗时，
不含认证与网络往返——所以它在全自动脚本里是**进程内**测的（2000 次采样 + 200 次预热），
端到端那一行只作参考。

---

## 3. 环境变量（k6 脚本自己的，与平台运行时变量无关）

| 变量                                       | 说明                                | 默认值                                |
| ------------------------------------------ | ----------------------------------- | ------------------------------------- |
| `K6_BASE_URL`                              | 平台基础地址                        | `http://localhost:8080`               |
| `K6_PROJECT_ID`                            | 压测项目 ID                         | 占位 `prj_000…`                       |
| `K6_AGENT_ID`                              | 稳态调用使用的智能体 ID             | 占位 `agt_000…`                       |
| `K6_TOKEN`                                 | 访问令牌（`Authorization: Bearer`） | 空                                    |
| `K6_ENVIRONMENT`                           | 注册时使用的环境名                  | `dev`                                 |
| `K6_CAPABILITY`                            | 调用的能力名                        | `review_contract`                     |
| `K6_AGENT_BASE_URL`                        | 压测用 mock 智能体地址              | `https://agents.internal.example.com` |
| `K6_SCENARIO`                              | 场景选择（见 §2）                   | `all`                                 |
| `K6_SUMMARY_PATH`                          | 报告落盘路径（相对 k6 工作目录）    | `results/summary.json`                |
| `K6_SUMMARY_TREND_STATS`                   | **必须显式点名**，否则拿不到 p99    | k6 默认只有 `p(90)` / `p(95)`         |
| `K6_REGISTER_VUS` / `K6_REGISTER_DURATION` | 注册场景规模                        | `10` / `1m`                           |
| `K6_MANIFEST_VUS` / `K6_MANIFEST_DURATION` | 校验场景规模                        | `10` / `1m`                           |
| `K6_READ_VUS` / `K6_READ_DURATION`         | 读场景规模                          | `20` / `1m`                           |

---

## 4. 产物

| 产物                     | 内容                                                      |
| ------------------------ | --------------------------------------------------------- |
| `results/summary-*.json` | 每个场景一份：归一化指标行 + k6 原始指标（`raw_metrics`） |
| `results/verdict.json`   | 全自动实测的结论（判定项 + 用例 + 失败现场日志）          |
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

---

## 6. 与基线表的对应

| 基线     | 定义                          | 判定方式                                                |
| -------- | ----------------------------- | ------------------------------------------------------- |
| **M1-1** | 注册链路端到端 p99 < 300 ms   | k6 `m1_register` 场景的 `p(99)`                         |
| **M1-2** | Manifest 校验耗时 p99 < 50 ms | **进程内** `validateManifest` 的 `p(99)`（2000 次采样） |

基线数字的**真源**是 [capacity-testing.md §7](../docs/engineering/capacity-testing.md)；
全自动脚本从那份文档里**解析**基线，解析不出来直接硬失败——
"文档改了、脚本没改"必须**显形**，而不是变成一份悄悄过期的判定。
