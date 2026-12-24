/**
 * 编排 DSL 的测试夹具。
 *
 * 真源：`docs/contracts/orchestration.schema.json` + `docs/contracts/orchestration.md` §5。
 *
 * 夹具刻意做成**最小可用**的合法 DSL，这样每条规则的用例只需要改动一处，
 * 失败原因不会被无关的 Schema 报错淹没。
 */

/** 一份最小合法的 DSL：`start`（agent）→ `done`（end）。 */
export function validDsl(): Record<string, unknown> {
  return {
    schema_version: "1.0",
    name: "risk-review",
    inputs: {
      order_id: { type: "string", description: "订单号" },
    },
    nodes: [
      {
        id: "start",
        type: "agent",
        agent: { agent_name: "risk-rule-engine", capability: "check" },
        input_map: { order_id: "{{ inputs.order_id }}" },
      },
      { id: "done", type: "end" },
    ],
    edges: [{ from: "start", to: "done" }],
  };
}

/** 取某条规则编号的全部错误。 */
export function errorsOf(
  errors: readonly { readonly rule_id: string }[],
  ruleId: string,
): readonly { readonly rule_id: string }[] {
  return errors.filter((error) => error.rule_id === ruleId);
}
