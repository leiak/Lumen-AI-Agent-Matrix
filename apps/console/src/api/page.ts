/**
 * 统一的 offset 分页信封。
 *
 * 真源：`docs/contracts/response-envelope.md` §4（`PageMeta`）与
 * `docs/contracts/openapi.yaml` 的 `components.schemas.PageMeta`。
 *
 * ## 为什么单独一个模块
 *
 * 契约里**每个**列表端点的 `data` 都是同一个形状（`items` / `page` /
 * `page_size` / `total` / `has_next`）。它原先住在 `api/agents.ts` 里，
 * 于是 `credentials.ts` / `versions.ts` 都要从"智能体模块"里 import 一个
 * 通用类型——依赖方向是反的（模块之间没有依赖关系，只有形状相同）。
 * 把它提到独立模块，各 API 模块按需 import，**谁都不欠谁**。
 */

/** 统一的 offset 分页信封（console-views §2.1 的 `data` 层）。 */
export interface Page<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}
