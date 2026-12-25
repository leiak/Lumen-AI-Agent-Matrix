/**
 * 异步事件流的小工具。
 *
 * ## 为什么不用 `async function*`
 *
 * 有些事件流是**已知长度**的固定序列（比如"不支持流式"时的那两条事件）。
 * 用 `async function*` 写它们会触发 ESLint 的 `require-await`——
 * 那个规则是对的：一个不需要 `await` 的 `async` 生成器，
 * 多出来的 `async` 只是让读者误以为里面有异步等待。
 *
 * 这里用**显式的异步迭代器协议**实现同样的语义：
 * 不挂假的 `await`，也不改变行为（同样是"按顺序吐事件，吐完即结束"）。
 */

import type { AdapterStreamEvent } from "../domain/adapter-contract";

/**
 * 把一个**已知长度**的事件序列包装成异步可迭代对象。
 *
 * 序列只能被遍历一次——第二次 `Symbol.asyncIterator()` 会重新从头开始，
 * 这与生成器的语义一致（每次调用 `Symbol.asyncIterator()` 得到一个新迭代器）。
 */
export function singlePassStream(
  events: readonly AdapterStreamEvent[],
): AsyncIterable<AdapterStreamEvent> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<AdapterStreamEvent> {
      let index = 0;
      return {
        next(): Promise<IteratorResult<AdapterStreamEvent>> {
          const value = events[index];
          index += 1;
          if (value === undefined) {
            return Promise.resolve({ done: true, value: undefined });
          }
          return Promise.resolve({ done: false, value });
        },
      };
    },
  };
}
