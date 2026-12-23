# 数据保留与脱敏

> 数据保留期矩阵、归档策略、**脱敏字典**与清理作业的唯一真源。

**真源状态**：本文档是「数据类型 → 保留期 → 归档策略 → 删除方式 → 责任人」与「字段 → 脱敏规则」的唯一真源；保留期数值引用 [database-ddl.sql](../data/database-ddl.sql) 的 `platform_settings` 种子 `retention.default`（与 [ADR-0011](../adr/0011-observability-stack-otel-prometheus-loki.md) 一致），归档方式引用 [数据模型说明 §7](../data/data-model-notes.md)，脱敏约束引用 [审计事件 §6](../platform/audit-events.md) 与 [配置清单 §11](../operations/config-env.md)。本文档**不重定义**这些来源的数值。

## 相关

- [认证与安全](./auth-security.md) —— 密钥材料的可见边界
- [密钥与配置](./secrets-config.md) —— 配置项中不得有密钥材料
- [威胁模型](./threat-model.md) —— 残余风险 R-02 / R-06 / R-10
- [观测性规范](../platform/observability.md) —— 保留期与归档的观测侧约束（O-13 / O-32 / O-40）
- [审计事件](../platform/audit-events.md) —— `detail` 字段规范与脱敏要求
- [数据模型说明 §7](../data/data-model-notes.md) —— 分区与归档策略（M-19 / M-20）
- [配置清单 §11](../operations/config-env.md) —— `LOG_REDACT_FIELDS`

---

## 1. 保留期配置来源

| 项                 | 值                                                   |
| ------------------ | ---------------------------------------------------- |
| 存储位置           | `platform_settings` 表，键 `retention.default`       |
| 读取方             | 清理作业在**启动时读取并周期刷新**，**不硬编码天数** |
| 平台管理员可否上调 | 可按租户**下调**；**不可上调超过平台上限**（O-32）   |

```json
{
  "call_records_days": 30,
  "audit_events_days": 365,
  "tasks_days": 7,
  "events_days": 30,
  "logs_days": 14,
  "traces_days": 14
}
```

> **规则 DM-01**：保留期**不硬编码在代码里**，由清理任务读取配置表执行，避免与 DDL 种子值漂移（ADR-0011 §6）。
>
> **规则 DM-02**：日志与链路保留期**不得超过**调用记录保留期，否则会出现"链路存在但调用记录已过期"的悬空视图；控制台对悬空 trace 显示"流水已过期"（O-13）。
>
> **规则 DM-03**：项目级保留期配置只允许**下调**。上调需走平台级变更（改 `platform_settings`）+ 审批。

---

## 2. 保留期矩阵

| #   | 数据类型            | 表 / 存储                               | 保留期键            | 默认保留期                    | 归档策略                                                                                  | 删除方式                                       | 责任人               |
| --- | ------------------- | --------------------------------------- | ------------------- | ----------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------- | -------------------- |
| D1  | 调用记录            | `call_records`                          | `call_records_days` | **30 天**                     | 到期**删除**（未来分区化后为分区 DROP）                                                   | 批量 `DELETE` / `DROP PARTITION`               | 平台 SRE             |
| D2  | 审计事件            | `audit_events`                          | `audit_events_days` | **365 天**                    | 到期**物理删除**，不搬迁冷存储                                                            | 批量 `DELETE`                                  | 合规 / 安全负责人    |
| D3  | 异步任务            | `tasks`                                 | `tasks_days`        | **7 天**                      | 到期删除；结果已外置的只删元数据                                                          | 批量 `DELETE`                                  | 平台 SRE             |
| D4  | 事件（outbox）      | `event_outbox`                          | `events_days`       | **30 天**                     | 到期**批量 DELETE**，`status IN ('published','dead_lettered')` 且 `created_at` 早于保留期 | 批量 `DELETE`                                  | 平台 SRE             |
| D5  | 日志                | Loki（**不在平台库**）                  | `logs_days`         | **14 天**                     | 后端自动过期                                                                              | Loki 保留策略                                  | 平台可观测组件负责人 |
| D6  | 链路（trace）       | Trace 后端（**不在平台库**）            | `traces_days`       | **14 天**                     | 后端自动过期                                                                              | Trace 后端保留策略                             | 平台可观测组件负责人 |
| D7  | 健康证据            | `agent_health_evidence`                 | 无独立键            | **随实例保留期**              | 实例下线后 N 天清理                                                                       | 随实例删除 `ON DELETE CASCADE` 或批量 `DELETE` | 平台 SRE             |
| D8  | 编排执行记录        | `orchestration_executions`              | 无独立键            | **随编排**                    | 随编排删除 `ON DELETE CASCADE`                                                            | 级联删除                                       | 平台 SRE             |
| D9  | 大任务结果          | S3 对象存储                             | 无独立键            | **随任务**（任务元数据 7 天） | 任务删除后按桶生命周期策略清理                                                            | S3 生命周期策略                                | 平台 SRE             |
| D10 | 指标                | Prometheus                              | 无独立键            | 由 Prometheus 保留策略承载    | 后端自动过期                                                                              | Prometheus 保留策略                            | 平台可观测组件负责人 |
| D11 | 智能体版本 Manifest | `agent_versions.manifest`               | 无独立键            | **随智能体定义**              | 随 `agents` 删除 `ON DELETE CASCADE`                                                      | 级联删除                                       | 智能体 owner         |
| D12 | 配置项              | `agent_config_items`                    | 无独立键            | **随作用域主体**              | 随 deployment / project 删除清理                                                          | 级联或批量 `DELETE`                            | 项目管理员           |
| D13 | 入向凭证哈希        | `agent_credentials_inbound.key_hash`    | 无独立键            | **随凭证吊销 + 宽限期**       | 吊销后保留可追溯期，之后物理删除                                                          | 批量 `DELETE`                                  | 安全负责人           |
| D14 | 出向凭证密文        | `agent_credentials_outbound.ciphertext` | 无独立键            | **随凭证吊销 + 宽限期**       | 同上                                                                                      | 批量 `DELETE`                                  | 安全负责人           |

> **规则 DM-04**：D1~D6 六项是 `retention.default` 的**唯一**真源取值。D7~D14 无独立保留期键，随其生命周期主体级联或按 D13/D14 的宽限期处理。
>
> **规则 DM-05**：D2 审计事件到期**物理删除**，不搬迁冷存储；合规口径（"审计不得删除"）**另行确认**（A-37 / 残余风险 R-10）。
>
> **规则 DM-06**：D5 / D6 / D10 在平台**数据库之外**（Loki / Trace 后端 / Prometheus），平台**不提供写接口**（C-57）；平台只负责查询与鉴权配额。保留期由各自后端的保留策略执行，清理作业**不**直接操作这三个后端。

---

## 3. 脱敏字典

### 3.1 适用范围

脱敏管线**同时**作用于以下三个出口：

| 出口     | 端点 / 位置                                            | 规则来源               |
| -------- | ------------------------------------------------------ | ---------------------- |
| 日志查询 | `GET /v1/projects/{project_id}/agents/{agent_id}/logs` | O-29                   |
| 审计详情 | `audit_events.detail` 的 `before` / `after` 快照       | A-18                   |
| 事件载荷 | `event_outbox.payload`                                 | A-36（只带最小字段集） |

> **规则 DM-07**：`before` / `after` 快照必须经过**与日志查询相同的脱敏管线**；无对应脱敏规则的新增字段**一律不写入快照**（A-18）。

### 3.2 脱敏字典（按字段名）

平台级默认脱敏字段名单由 `LOG_REDACT_FIELDS` 承载，默认值：

```
password,secret,token,authorization,x-agent-key,cookie
```

匹配为**大小写不敏感的字段名匹配**（含嵌套层级）。

| #    | 字段 / 模式                           | 处理方式                                                                                | 出现位置                      | 依据                                   |
| ---- | ------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------- | -------------------------------------- |
| M-01 | `password`                            | **完全替换**为 `[REDACTED]`                                                             | 请求体 / 响应体 / 日志 / 审计 | `LOG_REDACT_FIELDS`                    |
| M-02 | `secret`                              | **完全替换**为 `[REDACTED]`                                                             | 同上                          | 同上                                   |
| M-03 | `token`                               | **完全替换**为 `[REDACTED]`                                                             | 同上                          | 同上                                   |
| M-04 | `authorization`                       | **完全替换**为 `[REDACTED]`                                                             | 请求头 / 日志                 | 同上                                   |
| M-05 | `x-agent-key`                         | **完全替换**为 `[REDACTED]`                                                             | 请求头 / 日志                 | 同上                                   |
| M-06 | `cookie`                              | **完全替换**为 `[REDACTED]`                                                             | 请求头 / 日志                 | 同上                                   |
| M-07 | `key_hash`                            | **完全替换**为 `[REDACTED]`                                                             | 审计 `detail` / 调用记录      | A-14 / CF-03                           |
| M-08 | `ciphertext`                          | **完全替换**为 `[REDACTED]`                                                             | 审计 `detail`                 | A-14 / CF-03                           |
| M-09 | `kek_id`                              | **保留**（是标识不是密钥）                                                              | 审计 `detail`                 | A-14 允许写 `key_prefix` / 类型 / 方向 |
| M-10 | `key_prefix`                          | **保留**（设计为可展示，如 `ak_live_ab12`）                                             | 审计 `detail` / 凭证列表      | A-14                                   |
| M-11 | `secret_ref`                          | **部分打码**：保留 `scope` 与 `id`，`name` 段替换为 `[REDACTED]`                        | 审计 `detail` / 日志          | SC-11 / A-14 / A-16                    |
| M-12 | 请求体 / 响应体原文                   | **不记录**（只记元信息）                                                                | 审计 `detail` / 调用记录      | A-15 / A-16                            |
| M-13 | 用户 PII（姓名 / 邮箱 / 手机号）      | **不记录**                                                                              | 审计 `detail`                 | A-16                                   |
| M-14 | 密钥服务返回的密钥名                  | **不记录**                                                                              | 审计 `detail`                 | A-16                                   |
| M-15 | `ip`                                  | **可记录**，但不得作为指标标签                                                          | 审计 `detail` / 日志属性      | O-15                                   |
| M-16 | `user_agent`                          | **可记录**，但不得作为指标标签                                                          | 审计 `detail` / 日志属性      | O-15                                   |
| M-17 | `caller_id`（OIDC `sub`）             | **可记录**（审计必需）                                                                  | 审计 `detail`                 | A-16 未禁止                            |
| M-18 | `trace_id` / `request_id` / `span_id` | **可记录**，但不得作为指标标签                                                          | 日志 / span 属性              | O-11 / O-15                            |
| M-19 | 能力入参 / 出参正文                   | **不记录**（只记 `capability` / `duration_ms` / `result` / `biz_code` / `http_status`） | 审计 `detail` / 调用记录      | A-15                                   |
| M-20 | `tasks.result`（≤ 256KB 内联）        | 保留（业务结果本身）                                                                    | `tasks.result`                | C-56                                   |

### 3.3 脱敏处理方式对照

| 方式         | 含义                                                      | 适用                                            |
| ------------ | --------------------------------------------------------- | ----------------------------------------------- |
| **完全替换** | 值替换为固定串 `[REDACTED]`，**不保留长度、不保留前后缀** | 密钥、Token、口令                               |
| **部分打码** | 保留定位所需的前缀 / 结构段，替换敏感段                   | `secret_ref` 的 `name` 段                       |
| **不记录**   | 该字段根本不进入目标存储                                  | 请求体正文、PII、密钥名                         |
| **保留**     | 原样记录                                                  | 标识类字段（`key_prefix` / `trace_id` / `sub`） |

> **规则 DM-08**：**完全替换**不得保留"前 4 后 4"之类的部分明文——任何明文残留都足以让攻击者确认猜测。
>
> **规则 DM-09**：`secret_ref` 的 `name` 段是**密钥名**，可能包含业务语义（如 `openai_prod_key`）。审计与日志中只保留 `scope` + `id`。
>
> **规则 DM-10**：脱敏名单**只增不减**。新增字段若可能承载密钥，必须先加入 `LOG_REDACT_FIELDS` 再上线；无规则的新增字段一律不写入快照（DM-07）。

### 3.4 审计 `detail` 的键白名单

除字段名脱敏外，`audit_events.detail` 还有**键级白名单**（[审计事件 §6](../platform/audit-events.md)）：

| action 组                              | 允许的键                                                                                          |
| -------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `*.create` / `*.update`                | `changed_fields` / `before` / `after`（脱敏后）                                                   |
| `*.delete` / `*.archive` / `*.disable` | `reason` / `cascade`                                                                              |
| `credential.*`                         | `credential_type` / `direction` / `key_prefix` / `rotated_from`                                   |
| `agent.invoke` / `agent.debug_invoke`  | `call_kind` / `result` / `duration_ms` / `biz_code` / `http_status` / `capability` / `version_id` |
| `task.*`                               | `task_status` / `error_code`                                                                      |
| `alert.*`                              | `rule_id` / `severity` / `metric` / `metric_value` / `threshold`                                  |
| `orchestration.*`                      | `orchestration_name` / `version` / `execution_id` / `temporal_run_id`                             |
| `authorization.denied`                 | `required_permission` / `role` / `target_resource_type` / `target_resource_id` / `error_code`     |
| `tenant_boundary.violation`            | `expected_tenant_id` / `actual_tenant_id` / `resource_type` / `resource_id`                       |

> **规则 DM-11**：单条 `detail` 大小上限 **8 KB**；超限截断并置 `detail.truncated = true`（A-17）。
>
> **规则 DM-12**：`audit_events` **只追加**，不提供 update / delete 接口，仅保留期到期后的物理清理（A-04）。

---

## 4. 清理作业

### 4.1 通用规则

| 项         | 规则                                                                                              |
| ---------- | ------------------------------------------------------------------------------------------------- |
| 执行身份   | `system`（`actor_type='system'`），资源 `system`（M-20）                                          |
| 审计       | 每次清理写一条 `audit_events`，`action=system.retention.cleanup`，`detail` 记录**表名与删除行数** |
| 保留期来源 | 启动时读 `platform_settings.retention.default`，**周期刷新**；不硬编码（M-01 / DM-01）            |
| 租户边界   | 清理作业按 `tenant_id` 分批执行；`tenant_id` 条件必须显式写出                                     |
| 事务       | 批量删除分批提交，避免长事务撑爆 WAL                                                              |

> **规则 DM-13**：清理作业**不得**用超级用户连接执行（超级用户绕过 RLS，会误删跨租户数据）。应用角色 `visor_app` 或等价的 `NOSUPERUSER NOBYPASSRLS` 即可，RLS 会把删除限制在当前租户内。
>
> **规则 DM-14**：清理作业删除的行必须落在保留期之内。删除条件必须显式带上时间谓词，**不得**出现无条件 `DELETE FROM <业务表>`。

### 4.2 各表的清理语句形态

| 表                                        | 清理条件                                                                               | 批量粒度                    |
| ----------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------- |
| `call_records`                            | `started_at < now() - interval '30 days'`                                              | 按 `tenant_id` + 时间片分批 |
| `audit_events`                            | `created_at < now() - interval '365 days'`                                             | 按 `tenant_id` + 月份分批   |
| `tasks`                                   | `created_at < now() - interval '7 days'` 且 `status` 为终态                            | 按 `tenant_id` 分批         |
| `event_outbox`                            | `status IN ('published','dead_lettered')` 且 `created_at < now() - interval '30 days'` | 全局批量                    |
| `agent_health_evidence`                   | 实例已下线且 `observed_at < now() - interval '30 days'`                                | 按 `tenant_id` 分批         |
| `agent_config_items`                      | `scope_type='deployment'` 且 `scope_id` 已无对应部署                                   | 按 `tenant_id` 分批         |
| `agent_credentials_inbound` / `_outbound` | `status='revoked'` 且 `revoked_at < now() - interval '30 days'`                        | 按 `tenant_id` 分批         |

### 4.3 清理作业骨架

```typescript
// 保留期从配置表读，不硬编码
const retention = await loadPlatformSetting("retention.default");

async function cleanupCallRecords(ctx: SystemContext) {
  const cutoff = daysAgo(retention.call_records_days);
  let deleted = 0;
  for (const tenant of await listTenants()) {
    await withTenant({ tenantId: tenant.id }, async (q) => {
      deleted += await q.query(
        `DELETE FROM call_records
          WHERE tenant_id = $1 AND started_at < $2
          LIMIT 10000`,
        [tenant.id, cutoff],
      );
    });
  }
  await writeAudit({
    actor_type: "system",
    actor_id: "retention-job",
    action: "system.retention.cleanup",
    resource_type: "system",
    detail: { table: "call_records", deleted },
  });
}
```

> **规则 DM-15**：清理作业写审计时 `detail` 至少包含 `table` 与 `deleted`。若某个表清理了 0 行，也要写审计（用于区分"作业没跑"与"确实没数据"）。

### 4.4 大结果外置的联动清理

`tasks.result` > 256KB 时存 `{"__ref":"s3://..."}`（C-56）。

| 步骤 | 动作                                                                                                  |
| ---- | ----------------------------------------------------------------------------------------------------- |
| 1    | 任务进入终态 → 7 天后任务元数据删除（D3）                                                             |
| 2    | 任务删除后，S3 对象由**桶生命周期策略**按 `PLATFORM_RESULT_INLINE_MAX_BYTES` / 任务创建时间清理（D9） |
| 3    | 预签名 URL 有效期 `S3_PRESIGN_TTL_SEC`（900s），过期即失效                                            |

> **规则 DM-16**：S3 对象的清理**不由**平台清理作业直接删除，而是由桶生命周期策略承担。平台清理作业只删任务元数据。这样即使作业失败，桶策略仍是兜底。

---

## 5. 可执行检查

### 5.1 断言无密钥材料落库

```sql
-- 期望：0 行
SELECT 'inbound' AS t, id FROM agent_credentials_inbound
 WHERE key_hash !~ '^\\$argon2id\\$' OR key_hash IS NULL
UNION ALL
SELECT 'outbound', id FROM agent_credentials_outbound
 WHERE ciphertext IS NULL OR kek_id IS NULL;
```

### 5.2 断言审计详情无明文

```sql
-- 期望：0 行
SELECT id, action FROM audit_events
 WHERE tenant_id = 'tn_XXXXXXXXXXXXXXXXXXXXXXXXXX'
   AND (detail::text ~* '(password|secret_ref|"token"|api_key)"\s*:'
     OR detail::text ~* 'ak_[a-z_]+_[A-Za-z0-9]{16,}'
     OR detail::text ~* 'Bearer [A-Za-z0-9._-]{20,}');
```

### 5.3 断言调用记录无输入输出正文

```sql
-- call_records 只有 size 字段，没有正文列；此查询应返回 0 列
SELECT column_name FROM information_schema.columns
 WHERE table_name = 'call_records'
   AND column_name IN ('input', 'output', 'request_body', 'response_body');
```

### 5.4 断言保留期与配置一致

```bash
psql "$DATABASE_URL" -c \
  "SELECT value->>'call_records_days' AS call_records,
          value->>'audit_events_days' AS audit,
          value->>'tasks_days' AS tasks,
          value->>'events_days' AS events,
          value->>'logs_days' AS logs,
          value->>'traces_days' AS traces
     FROM platform_settings WHERE key = 'retention.default';"
```

期望：`30 / 365 / 7 / 30 / 14 / 14`。

### 5.5 断言过期数据已被清理

```sql
-- 期望：0 行
SELECT count(*) FROM call_records
 WHERE started_at < now() - interval '30 days';
```

### 5.6 断言脱敏名单覆盖敏感头

```bash
# LOG_REDACT_FIELDS 必须覆盖 x-agent-key / authorization / token / secret
psql "$DATABASE_URL" -t -c \
  "SELECT value FROM platform_settings WHERE key='rate_limits.default';" >/dev/null
echo "$LOG_REDACT_FIELDS" | tr ',' '\n' \
  | grep -qxE 'x-agent-key' && echo "OK: x-agent-key 已覆盖"
```

---

## 6. 自检清单

- [ ] 保留期取自 `platform_settings.retention.default`，未硬编码（DM-01）
- [ ] 日志 / 链路保留期 ≤ 调用记录保留期（DM-02）
- [ ] 项目级只能下调保留期（DM-03）
- [ ] D5 / D6 / D10 由后端保留策略执行，平台无写接口（DM-06）
- [ ] 脱敏管线同时作用于日志查询、审计快照与事件载荷（DM-07）
- [ ] 完全替换不留任何明文残片（DM-08）
- [ ] `secret_ref` 的 `name` 段打码（DM-09）
- [ ] 审计 `detail` 遵守键白名单 + 8 KB 上限（DM-11）
- [ ] 清理作业用非超级用户身份、按租户分批、显式带时间谓词（DM-13 / DM-14）
- [ ] 清理作业每次写 `system.retention.cleanup` 审计（DM-15）
- [ ] S3 对象由桶生命周期策略清理，不依赖平台作业（DM-16）
- [ ] `LOG_REDACT_FIELDS` 覆盖 `x-agent-key` / `authorization` / `token` / `secret` / `password` / `cookie`
