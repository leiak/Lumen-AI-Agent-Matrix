# AgentVisor 可视化怎么做：场景拆解 + 技术选型

先明确一件事：**“可视化”不是一个技术，而是一组场景**。每个场景的技术选型不同，混在一起谈会选错库。下面按场景拆，再给统一技术栈和落地路线。

---

## 1. 可视化场景清单与优先级

| # | 场景 | 交互形态 | 优先级 | 技术难度 |
|---|---|---|---|---|
| 1 | 项目/智能体列表、详情 | 表格 + 卡片 + Tab | P0 | 低 |
| 2 | 注册向导 + Manifest 编辑 | 分步表单 + JSON 编辑器 + Schema 校验 | P0 | 中 |
| 3 | 调用调试台 | 动态表单（按 input_schema 渲染）+ 结果/流式展示 | P0 | 中 |
| 4 | 指标图表（QPS/延迟/错误率） | 折线/柱状/热力 | P0 | 低 |
| 5 | 实时状态（心跳/在线/告警） | 状态灯 + 实时列表 + 推送 | P1 | 中 |
| 6 | 拓扑图（项目-智能体-能力-依赖） | 关系图，缩放/拖拽/高亮 | P1 | 高 |
| 7 | 调用链追踪 | 瀑布图/Gantt | P1 | 中 |
| 8 | 编排画布 | 拖拽 DAG、连线、节点配置 | P2 | 高 |
| 9 | 监控大屏 | 全屏看板 | P2 | 中 |
| 10 | 智能体市场 | 卡片瀑布流 | P3 | 低 |

**结论：P0 用常规 Web 技术就能做完；真正的“可视化难点”在 6 拓扑、8 编排画布、5 实时。**

---

## 2. 前端整体技术栈（推荐组合）

| 层 | 选型 | 理由 |
|---|---|---|
| 框架 | **React 18 + TypeScript** | 图/画布生态最全，G6/X6/React Flow 都是一等公民 |
| 构建 | **Vite** | 快，生态成熟 |
| 路由 | React Router v6 | 标准 |
| 服务端状态 | **TanStack Query** | 缓存、轮询、失效、乐观更新，天然适配“列表+详情+指标” |
| 客户端状态 | Zustand | 轻量，画布/全局 UI 状态 |
| UI 组件 | **Ant Design 5** | 中后台表单/表格/权限场景最省事；若追求定制可 shadcn + Tailwind |
| 表格 | TanStack Table（或 AntD Table + 虚拟滚动） | 智能体/调用记录大数据量 |
| 图表 | **ECharts** | 指标、仪表盘、热力图全覆盖，中文文档好 |
| 关系/拓扑图 | **AntV G6** | 节点边、布局算法、Canvas 渲染、千级节点可扛 |
| 编排画布 | **AntV X6** 或 **React Flow** | X6 更适合流程编排（锚点/连线/对齐/小地图）；React Flow 更 React 化、轻 |
| JSON Schema 表单 | **Formily**（或 react-jsonschema-form） | Manifest 编辑、调用调试台动态表单的核心 |
| 代码/JSON 编辑 | **Monaco Editor** | Manifest JSON 编辑、DSL 编辑，带 Schema 提示 |
| 实时 | **WebSocket**（+ SSE 兜底） | 状态、心跳、告警、调用流 |
| 布局算法 | **dagre / elkjs**（前端 Worker 内跑） | DAG 自动布局 |
| API 类型 | **openapi-typescript / orval** 由 OpenAPI 生成 | 与前面定义的接口契约强一致 |
| 测试 | Vitest + Playwright | 组件 + E2E |

**一句话组合：React + TS + Vite + AntD + TanStack Query + ECharts + G6 + X6 + Formily + Monaco + WebSocket。**

---

## 3. 后端可视化配套

前端可视化不是纯前端的事，拓扑、指标、实时都需要后端配合。

| 能力 | 方案 | 说明 |
|---|---|---|
| BFF 聚合层 | **NestJS**（与前端同 TS）或 Go | 为控制台聚合详情/概览/拓扑，避免前端拼 N 个接口 |
| 拓扑数据 | 初期 **PostgreSQL 递归 CTE**，二期 **Neo4j** | 项目-智能体-能力-依赖是图，但初期规模小，PG 够用 |
| 指标存储 | **Prometheus / VictoriaMetrics** | 指标查询走 PromQL，前端 ECharts 渲染 |
| 日志/调用链 | Loki/ELK + **OpenTelemetry** | 调用链瀑布图数据源 |
| 实时推送 | **WebSocket 网关**（NestJS Gateway / Go） | 心跳、状态、告警、调用事件增量推送 |
| 布局计算 | 前端 dagre/elkjs 为主，复杂图后端算 | 避免前端卡顿 |
| 事件总线 | Kafka / NATS / Redis Stream | 状态变更 → 推送 → 前端刷新 |

---

## 4. 核心场景的具体做法

### 4.1 拓扑图（P1，难点一）

**画什么**：`项目 → 环境 → 智能体 → 能力 → 依赖`，节点带状态色（在线/离线/降级），边表示部署/调用/依赖。

**怎么做**：
- 用 **G6**，`dagre` 或 `force` 布局，节点自定义 React 组件（状态灯 + 名称 + QPS）。
- 数据接口：`GET /v1/projects/{id}/topology` 返回 `{nodes, edges}`，BFF 聚合。
- 规模：项目级通常几十到几百节点，G6 Canvas 渲染够用；上千节点切 WebGL 渲染器。
- 交互：缩放、拖拽、点击节点弹出详情抽屉、按类型/状态过滤、搜索高亮。
- 实时：节点状态通过 WS 推送，**只 patch 对应节点颜色**，不整图重绘。

**坑**：布局每次重算会“跳”，要缓存位置；节点多时用 Web Worker 算布局。

### 4.2 编排画布（P2，难点二）

**画什么**：拖拽节点（agent/condition/parallel/human_approval/end）、连线、节点配置面板，产出第 18 节的 DSL。

**怎么做**：
- **X6**（流程图能力强）或 **React Flow**（React 组件化好、上手快）。
- 节点用自定义 React 组件渲染（显示智能体名 + 能力 + 状态）。
- 左侧节点面板拖入画布，右侧属性面板编辑（Formily 渲染节点配置）。
- 连线校验：禁止环、类型匹配。
- 保存时序列化为 DSL JSON，调 `POST /orchestrations/{id}/validate` 校验。
- 执行态：节点按运行状态变色（pending/running/success/failed），数据来自 WS。

**选型建议**：要“流程图/编排”语义重 → X6；要“轻量、React 原生、快速迭代” → React Flow。团队 React 熟、要快 → React Flow。

### 4.3 实时状态（P1）

- WS 通道 `/v1/ws/events`，按 `project_id` 订阅。
- 事件：`agent.online/offline/degraded`、`call.finished`、`alert.triggered`。
- 前端用 TanStack Query 的 `setQueryData` 做**增量更新**，不整表刷新。
- 状态灯组件订阅 store，闪烁/脉冲动画。
- 高频指标用**节流 + 降采样**，别让 WS 打爆渲染。

### 4.4 动态表单（P0，最实用）

Manifest 编辑和调用调试台都依赖 **JSON Schema → 表单**：
- **Formily**：`SchemaField` 直接吃 JSON Schema，联动、校验、布局都强。
- 调用调试台：选能力 → 按 `input_schema` 渲染表单 → 填参 → 调 invoke → 按 `output_schema` 展示结果。
- 流式结果：SSE 事件流逐段 append 到结果区。

### 4.5 指标图表（P0）

- ECharts 折线/柱状/热力，数据来自 `/metrics`（PromQL 代理）。
- 统一封装 `MetricChart` 组件：时间范围选择、步长、对比、下钻。
- 大屏场景复用同一组件，全屏 + 自动轮播。

### 4.6 调用链瀑布图（P1）

- 数据来自 OTel / call_records 的 span 树。
- 用 ECharts 自定义 series 或轻量自研瀑布图（横向时间轴，每 span 一行）。
- 点击 span 看 attributes（agent_id、capability、biz_code）。

---

## 5. 工程与性能要点

| 问题 | 做法 |
|---|---|
| 前后端契约漂移 | OpenAPI → 生成 TS 类型（orval），CI 校验 |
| 大表格卡顿 | 虚拟滚动（TanStack Virtual），分页 + 服务端排序 |
| 拓扑/画布卡顿 | Canvas 渲染、Web Worker 布局、节点按需渲染 |
| 实时刷爆 | WS 增量 patch、节流、指标降采样、可见性暂停 |
| 首屏慢 | 路由级代码分割，G6/X6/Monaco 懒加载（体积大） |
| 权限可见性 | 路由守卫 + 按钮级权限（权限点来自第 2 节） |
| 主题/大屏 | AntD ConfigProvider + CSS 变量，大屏独立布局 |

**体积提醒**：G6、X6、Monaco、ECharts 都偏大，务必按路由动态 `import()`，不要进主包。

---

## 6. 落地路线

| 阶段 | 交付 | 技术重点 |
|---|---|---|
| **MVP（4~6 周）** | 项目/智能体列表详情、注册向导、调用调试台、基础指标 | AntD + Formily + Monaco + ECharts + TanStack Query |
| **二期（4~6 周）** | 拓扑图、实时状态、告警看板、调用链 | G6 + WebSocket + OTel |
| **三期（6~8 周）** | 编排画布、执行态可视化、监控大屏 | X6/React Flow + dagre + WS |
| **四期** | 智能体市场、模板、成本看板 | 卡片流 + 复用图表 |

---

## 7. 最终推荐技术栈（一句话版）

**前端**：React 18 + TypeScript + Vite + Ant Design 5 + TanStack Query + Zustand + ECharts + AntV G6（拓扑）+ AntV X6 或 React Flow（编排）+ Formily（Schema 表单）+ Monaco（Manifest/DSL 编辑）+ WebSocket。
**后端配套**：NestJS BFF + PostgreSQL（初期拓扑）+ Prometheus/VictoriaMetrics（指标）+ OpenTelemetry（链路）+ WS 网关（实时）。
**契约**：OpenAPI 生成 TS 类型，CI 校验。

如果只能记三个关键决策：
1. **拓扑用 G6，编排用 X6/React Flow，别用 ECharts 画关系图**。
2. **动态表单用 Formily，直接吃 JSON Schema**，这是 Manifest 和调试台的效率核心。
3. **实时用 WS 增量 patch + TanStack Query**，不要轮询整表。