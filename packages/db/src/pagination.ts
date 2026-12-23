/**
 * 分页原语。
 *
 * 契约依据：`docs/contracts/api-index.md` §6（AI-12 ~ AI-16）。
 *
 * | 规则      | 内容                                                                                 |
 * | --------- | ------------------------------------------------------------------------------------ |
 * | **AI-12** | 只用 offset 分页。`page` 从 **1** 起，`page_size` 默认 **20**、上限 **200**         |
 * | **AI-13** | 越界参数 → `10001 INVALID_PARAM`（`page < 1`、`page_size < 1`、`page_size > 200`）  |
 * | **AI-14** | 响应 `data` 恒为 `{ items, page, page_size, total, has_next }`                        |
 * | **AI-15** | 不使用游标分页。旧码 `10008 RETIRED_INVALID_CURSOR` 作废留空，不复用（C-17）          |
 * | **AI-16** | 排序固定，未显式指定时按 `created_at DESC, id DESC`（保证分页稳定）                   |
 *
 * ## 为什么这里放"SQL 占位符拼装"这种看起来很琐碎的东西
 *
 * 因为它**被复制过**。每个仓储都要写一遍"把 `pageSize` / `offset` 推进参数数组、
 * 再把 `$${n}` 拼进 SQL"的样板，而**每一次复制都是一个可以写错的地方**：
 * 少推一个参数、占位符编号算错一位，表现是"分页第二页返回了第一页的数据"——
 * 这种缺陷不会报错，只会让用户以为平台在重复返回同一批记录。
 *
 * 把它收进一个函数后，占位符编号**只由一处**决定。
 */

/** 分页默认页大小（AI-12）。 */
export const DEFAULT_PAGE_SIZE = 20;

/** 分页最大页大小（AI-12 / AI-13）。 */
export const MAX_PAGE_SIZE = 200;

/** 分页参数（`page` 从 1 起）。 */
export interface PageParams {
  /** 页码，从 **1** 起。 */
  readonly page: number;
  /** 每页条数，1 ~ `MAX_PAGE_SIZE`。 */
  readonly pageSize: number;
}

/**
 * 分页结果。
 *
 * 字段名用 `page_size` / `has_next` 的**下划线**写法，与响应包络（AI-14）一致——
 * 这一层直接映射到 `data`，改名会在接口层再翻译一次，而翻译就是漂移的入口。
 */
export interface PageResult<T> {
  readonly items: readonly T[];
  /** 当前页码。 */
  readonly page: number;
  /** 当前页大小。 */
  readonly page_size: number;
  /** 过滤后的**总条数**（与分页无关）。 */
  readonly total: number;
  /** 是否还有下一页。 */
  readonly has_next: boolean;
}

/**
 * 把分页参数推进 SQL 参数数组，并返回 `LIMIT` / `OFFSET` 的占位符。
 *
 * ## 为什么占位符编号由这里算
 *
 * 参数数组是**顺序**的，占位符编号必须与数组下标严格对应。调用方往往在
 * 追加完过滤条件之后才需要分页占位符——所以这个函数**追加**参数并**返回**编号，
 * 调用方拿到的编号必然与它自己数组里的下标一致。
 *
 * ```ts
 * const params: unknown[] = [ctx.tenant_id, ctx.project_id];
 * const { limit, offset } = appendPageParams(params, { page, pageSize });
 * await client.query(`… LIMIT ${limit} OFFSET ${offset}`, params);
 * ```
 */
export function appendPageParams(
  params: unknown[],
  page: PageParams,
): { readonly limit: string; readonly offset: string } {
  const offset = (page.page - 1) * page.pageSize;
  params.push(page.pageSize, offset);
  return { limit: `$${params.length - 1}`, offset: `$${params.length}` };
}

/**
 * 由"当页行数 + 总条数"算出分页响应体（AI-14）。
 *
 * `has_next` 用 `page * pageSize < total` 判定——**不用** `items.length === pageSize`：
 * 后者在"最后一页刚好装满"时会多报一次"还有下一页"，点了就是空页。
 */
export function toPageResult<T>(
  items: readonly T[],
  total: number,
  page: PageParams,
): PageResult<T> {
  return {
    items,
    page: page.page,
    page_size: page.pageSize,
    total,
    has_next: page.page * page.pageSize < total,
  };
}

/**
 * 校验分页参数是否在契约范围内（AI-13）。
 *
 * **不在这里抛错**：本包不认识 HTTP，也不该认识错误码——
 * 越界参数是**接口层**的事（那里已经有 `parsePositiveInt`）。
 * 本函数返回"是否合法"，供接口层决定拒绝还是纠正。
 *
 * ## 为什么允许接口层"纠正"缺省值但不允许纠正越界值
 *
 * 缺省（`page` / `page_size` 都没传）是**契约规定的行为**（AI-12 给了默认值），
 * 用默认值是执行契约；越界则是**调用方写错了**——静默纠正会让调用方以为
 * 自己看的是第 1 页，而实际请求的是别的页（错误被藏起来）。
 */
export function isValidPageParams(page: PageParams): boolean {
  return (
    Number.isInteger(page.page) &&
    page.page >= 1 &&
    Number.isInteger(page.pageSize) &&
    page.pageSize >= 1 &&
    page.pageSize <= MAX_PAGE_SIZE
  );
}
