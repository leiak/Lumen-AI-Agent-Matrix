/**
 * Adapter 插件的基类：把**契约允许的默认行为**固定下来。
 *
 * **契约依据**：[适配器契约 §7.3](../../../../docs/contracts/adapter-contract.md)：
 * 「`cancelTask` 幂等：重复调用对已取消/已结束任务必须**无副作用且不抛错**；
 * 上游无取消语义时**静默成功**。」
 *
 * ## 为什么把"默认不抛错"写进基类
 *
 * 取消是**尽力而为**的动作（契约 §7.4「失败只告警不阻断」）。如果基类的默认
 * 行为是抛错，每个实现都会各自决定要不要吞掉它——于是有的实现抛、有的不抛，
 * 调用方就得写两套错误处理。基类把默认定成"静默成功"，
 * 需要真的取消上游的实现再**显式覆盖**它。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import type {
  Adapter,
  AdapterContext,
  AdapterHealthReport,
  AdapterRequest,
  AdapterResponse,
  AdapterStreamEvent,
} from "../domain/adapter-contract";

import { singlePassStream } from "./async-iterable";

/** Adapter 插件基类。 */
export abstract class BaseAdapter implements Adapter {
  /** 同步调用。子类必须实现。 */
  abstract invoke(req: AdapterRequest, ctx: AdapterContext): Promise<AdapterResponse>;

  /**
   * 流式调用。默认**不支持**——由子类覆盖。
   *
   * 默认实现返回一个只含 `start` + `error` 的事件流，
   * 而不是抛错：抛错会让"不支持流式"与"流式中途出错"两种情况混在一起，
   * 调用方分不清该回 `30007` 还是 `30004`。
   */
  invokeStream(req: AdapterRequest, ctx: AdapterContext): AsyncIterable<AdapterStreamEvent> {
    return unsupportedStream(req, ctx);
  }

  /** 取消异步任务。默认**静默成功**（上游无取消语义）。 */
  async cancelTask(_task_id: string, _ctx: AdapterContext): Promise<void> {
    // 契约 §7.3：上游无取消语义时静默成功。
  }

  /** 健康探测。默认**不健康**——子类必须覆盖才能通过注册期探测。 */
  healthProbe(_ctx: AdapterContext): Promise<AdapterHealthReport> {
    return Promise.resolve({
      healthy: false,
      reason: "health probe is not implemented by this adapter",
    });
  }
}

/** 构造一个"不支持流式"的事件流。 */
function unsupportedStream(
  req: AdapterRequest,
  ctx: AdapterContext,
): AsyncIterable<AdapterStreamEvent> {
  return singlePassStream([
    {
      event: "start",
      data: { trace_id: ctx.trace_id, span_id: "", capability: req.capability },
    },
    {
      event: "error",
      data: {
        trace_id: ctx.trace_id,
        span_id: "",
        code: ERROR_CODES.STREAM_UNSUPPORTED,
        message: "streaming unsupported",
      },
    },
  ]);
}
