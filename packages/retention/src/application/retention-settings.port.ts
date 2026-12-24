/**
 * 保留期设置的**持久化端口**（Port）。
 *
 * 契约依据：`docs/security/data-retention-and-masking.md` §1（保留期来源）、
 * DM-01（不硬编码）。
 *
 * ## 为什么"读配置"也要一个端口
 *
 * 保留期是**运行时配置**，不是编译期常量。用例层不应该知道它存在
 * `platform_settings` 表里——它只知道"给我一份策略"。
 * 于是"策略从哪来"这件事落在 infrastructure 层，
 * "策略怎么用"落在应用层与领域层。
 *
 * ## 读的是平台级配置，不是租户数据
 *
 * `platform_settings` **不在** RLS 列表内（它存的是平台自身的配置，
 * 不是某个租户的数据），因此实现以**跨租户只读事务**读取。
 * 但调用方仍必须是 `internal` 主体——HTTP 请求不该改保留期。
 */

import type { RequestContext } from "@agentvisor/tenancy";

import type { RetentionPolicy } from "../domain/retention-policy";

/** 保留期设置的持久化端口。 */
export interface RetentionSettingsRepository {
  /**
   * 读出平台当前的保留期策略。
   *
   * @throws PlatformError 配置项缺失或不可读。
   * @throws RetentionPolicyError 配置项存在但**不合法**（缺项 / 非整数 / < 1 天）。
   */
  loadPolicy(ctx: RequestContext): Promise<RetentionPolicy>;
}
