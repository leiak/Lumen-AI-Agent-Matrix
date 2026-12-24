/**
 * **运行期求值器**——执行模型端口 `OrchestrationEvaluator` 的实现。
 *
 * 契约依据：`docs/contracts/orchestration.md` §3.2（表达式方言）、§2.6（`transform` 算子）、
 * §3.3（表达式的语法与求值由执行引擎负责）；C-128（方言子集）。
 *
 * ## 为什么求值器住在 **app** 而不是包
 *
 * 求值器**只有一个消费者**——执行编排的 worker。ES-14 要求"新增公共工具包
 * 必须先论证不能放进已有包"，而这里的结论是**不需要包**。
 *
 * 更硬的一条理由是**打包**：Temporal 的 workflow 代码跑在受限沙箱里，
 * 沙箱只认 Temporal 白名单里的模块。`packages/orchestration` 的出口带着
 * `ajv`（模块级代码依赖 Node 的 `module`），把它打进 workflow bundle 会让
 * 沙箱在加载时就炸。所以执行期语义整体住在 app 里，只依赖
 * `@agentvisor/protocol`（零依赖）。
 *
 * ## 求值是**纯**的
 *
 * 不读时钟、不读数据库、不读环境变量——同一份作用域永远给出同一个结果。
 * 这是 Temporal 重放一致性的前提（ADR-0017 决策 5）。
 */

import type {
  OrchestrationEvaluator,
  OrchestrationNode,
  OrchestrationScope,
} from "../execution/execution-types";
import { evaluateExpression } from "./evaluator";
import { soleInterpolation, splitInterpolation } from "./interpolation";
import { parseExpression } from "./parser";
import { applyPathExpression } from "./path-expression";

/**
 * 运行期求值器。
 *
 * 无状态、可复用——作用域每次调用现传。
 */
export class RuntimeEvaluator implements OrchestrationEvaluator {
  /**
   * 求值一个条件表达式。
   *
   * 两种写法都接受（契约 §4.1 的示例两种都出现了）：
   *
   *   - `"{{ inputs.order_id != '' }}"`——整体是一个插值；
   *   - `"true"`——裸表达式（`cases[].when` 就是这种）。
   */
  evaluate(expression: string, scope: OrchestrationScope): Promise<unknown> {
    try {
      const inner = soleInterpolation(expression);
      const source = inner ?? expression.trim();
      // 端口是 Promise 形状（工作流统一 `await`），但求值本身是**同步纯函数**。
      return Promise.resolve(evaluateExpression(parseExpression(source), scope));
    } catch (error) {
      // 端口是 Promise 形状 ⇒ 失败必须表现为 **reject**，
      // 而不是同步抛出——同步抛出会让调用方的 `await` 走不到 catch。
      return Promise.reject(toError(error));
    }
  }

  /**
   * 渲染一段文本。
   *
   * 整体是一个插值 → 返回**原值**；否则 → 拼接成字符串。
   */
  render(text: string, scope: OrchestrationScope): Promise<unknown> {
    try {
      const parts = splitInterpolation(text);
      if (parts.length === 1 && parts[0]?.kind === "expression") {
        return Promise.resolve(evaluateExpression(parseExpression(parts[0].text), scope));
      }
      let out = "";
      for (const part of parts) {
        if (part.kind === "literal") {
          out += part.text;
          continue;
        }
        out += stringify(evaluateExpression(parseExpression(part.text), scope));
      }
      return Promise.resolve(out);
    } catch (error) {
      return Promise.reject(toError(error));
    }
  }

  /**
   * 执行一个 `transform` 算子。
   *
   * @param document 该节点的**数据源**——前驱节点的输出（没有前驱时是入口参数）。
   */
  async applyTransform(
    node: OrchestrationNode,
    scope: OrchestrationScope,
    document: unknown,
  ): Promise<unknown> {
    const transform = node.transform;
    if (transform === undefined) {
      return document;
    }
    // 数据源同时作为"当前值"：`select(.x)` 里的 `.` 指的是它。
    const localScope: OrchestrationScope = { ...scope, current: document };

    if (transform.op === "template") {
      const template = transform.template ?? "";
      // 模板的产物**一定是字符串**——即使模板整体就是一个插值。
      // 否则 `{{ inputs.order_id }}` 会把入口参数原样透出（可能是对象），
      // 下游拿到的是"类型取决于模板写法"的产物。
      return stringify(await this.render(template, localScope));
    }
    const expression = transform.expr ?? "";
    return applyPathExpression(expression, document, transform.op, localScope);
  }
}

/** 把任意抛出物规整成 `Error`（Promise 的 reject 理由必须是 `Error`）。 */
function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/** 把值转成字符串（插值拼接用）。 */
function stringify(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value) ?? "";
}
