-- =====================================================================
-- 迁移：0002_add_event_outbox_delivery_columns
-- =====================================================================
-- 目的：补齐 `event_outbox` 的两个缺口（C-145 裁决 ③ / ⑥）：
--       ① `dead_lettered_at` —— C-58 要求记录"投递彻底失败"的时刻，
--          但基线 DDL 里只有 `status='dead_lettered'`，**没有**这一列，
--          于是"这条事件什么时候死的"无处可查；
--       ② `idx_event_outbox_project_stream` —— 项目事件流
--          （`GET /v1/projects/{project_id}/events/stream`）按
--          `(tenant_id, project_id, created_at, id)` 顺序翻页，
--          没有这个索引就是每轮轮询一次全表扫描。
--
-- 关联裁决：C-58 / C-145
-- 可回滚性：可回滚（DROP INDEX + DROP COLUMN）
-- 影响表：event_outbox
-- 前置条件：0001_baseline 已应用
--
-- 说明：
--   1) 迁移在**单个事务内**完成（N-05b）：DDL 自带 BEGIN/COMMIT，
--      失败整体回滚。迁移不走 RLS 租户上下文，**不得**出现
--      `SET LOCAL app.tenant_id`（NM-5）。
--   2) `ADD COLUMN IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS` 让本迁移
--      **幂等**：新库按 0001 基线建表时已经带上这两项，本迁移是空操作；
--      旧库（0001 之前）走本迁移补齐。两条路径最终结构一致。
--   3) 本迁移**不删**任何东西——保留期清理由 `worker-cleanup` 负责
--      （`retention.default.events_days`），不在迁移里顺手做。
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- ① 投递终止时刻（C-58）
-- ---------------------------------------------------------------------
-- 为什么单独一列而不是从 `created_at` 推：
--   `created_at` 是**入队**时刻，`dead_lettered_at` 是**彻底失败**时刻。
--   两者之间可能隔了若干次重试（`attempts` / `next_retry_at`），
--   推导出来的失败时刻是假的。
ALTER TABLE event_outbox
  ADD COLUMN IF NOT EXISTS dead_lettered_at TIMESTAMPTZ;

COMMENT ON COLUMN event_outbox.dead_lettered_at IS
  '投递彻底失败（status=dead_lettered）的时刻；未失败则为 NULL。';

-- ---------------------------------------------------------------------
-- ② 项目事件流的翻页索引
-- ---------------------------------------------------------------------
-- 索引以 `tenant_id` 打头：所有查询都恒带租户条件（ES-56），
-- 与 `event_outbox` 的另两个索引不同——那两个是**唯一**不带
-- `tenant_id` 前缀的例外（`dedupe_key` 需要全局唯一，
-- `idx_event_outbox_pending` 是投递调度索引）。
CREATE INDEX IF NOT EXISTS idx_event_outbox_project_stream
  ON event_outbox (tenant_id, project_id, created_at, id);

COMMIT;
