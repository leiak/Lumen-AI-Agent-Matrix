/**
 * 编排 DSL 校验管线的单元测试。
 *
 * 断言与 `docs/engineering/testing/contract-testing.md` §6 的
 * `TC-ORC-O01-1` ~ `TC-ORC-O06-1` **逐条对齐**——契约测试锚点写在这里，
 * 是为了让"用例编号 ↔ 实现"一一可查。
 *
 * 真源：`docs/contracts/orchestration.schema.json`（结构）
 *      + `docs/contracts/orchestration.md` §5（平台规则）。
 */

import {
  EXPRESSION_RULE_ID,
  ruleErrorCode,
  toErrorDetails,
  validateDslStructure,
  validateOrchestrationDsl,
  type CapabilityResolver,
  type DslValidationError,
} from "@agentvisor/orchestration";

import { errorsOf, validDsl } from "./fixtures";

/** 找一条指定规则编号、且节点 id 匹配的错误。 */
function pick(
  errors: readonly DslValidationError[],
  ruleId: string,
  nodeId?: string,
): DslValidationError | undefined {
  return errors.find(
    (error) => error.rule_id === ruleId && (nodeId === undefined || error.node_id === nodeId),
  );
}

describe("编排 DSL 校验管线", () => {
  it("合法 DSL 通过全部校验", () => {
    const outcome = validateDslStructure(validDsl());
    expect(outcome.ok).toBe(true);
    expect(outcome.errors).toEqual([]);
  });

  it("TC-ORC-RULE-1：真源登记的规则编号都能取到错误码；未登记的编号被拒绝", () => {
    expect(ruleErrorCode("O-01")).toBe(20001);
    expect(ruleErrorCode("O-06")).toBe(20001);
    expect(ruleErrorCode("O-07")).toBe(10001);
    expect(() => ruleErrorCode("O-99")).toThrow(/O-99/);
  });
});

describe("TC-ORC-O01-1 图中有环", () => {
  it("报 rule_id=O-01，node_id 为环的起点", () => {
    const dsl = validDsl();
    dsl.nodes = [
      { id: "a", type: "agent", agent: { agent_name: "x", capability: "y" } },
      { id: "b", type: "agent", agent: { agent_name: "x", capability: "y" } },
      { id: "done", type: "end" },
    ];
    dsl.edges = [
      { from: "a", to: "b" },
      { from: "b", to: "a" },
    ];

    const outcome = validateDslStructure(dsl);
    expect(outcome.ok).toBe(false);
    const error = pick(outcome.errors, "O-01");
    expect(error).toBeDefined();
    expect(error?.node_id).toBe("a");
    expect(error?.code).toBe(20001);
  });
});

describe("TC-ORC-O02-1 悬空边", () => {
  it("报 rule_id=O-02，node_id 指向存在的那个端点，message 指明缺失节点", () => {
    const dsl = validDsl();
    // 契约测试的前置：边 `to` 指向不存在的节点 `rule_edg`，
    // 而 `rule_edge` 是**存在**的节点。
    dsl.nodes = [
      { id: "rule_edge", type: "agent", agent: { agent_name: "x", capability: "y" } },
      { id: "done", type: "end" },
    ];
    dsl.edges = [{ from: "rule_edge", to: "rule_edg" }];

    const outcome = validateDslStructure(dsl);
    expect(outcome.ok).toBe(false);
    const error = pick(outcome.errors, "O-02");
    expect(error).toBeDefined();
    expect(error?.node_id).toBe("rule_edge");
    expect(error?.message).toContain("rule_edg");
    expect(error?.code).toBe(20001);
  });
});

describe("TC-ORC-O03-1 无 end 节点", () => {
  it("报 rule_id=O-03，node_id 为空串", () => {
    const dsl = validDsl();
    dsl.nodes = [{ id: "start", type: "agent", agent: { agent_name: "x", capability: "y" } }];
    dsl.edges = [];

    const outcome = validateDslStructure(dsl);
    expect(outcome.ok).toBe(false);
    const error = pick(outcome.errors, "O-03");
    expect(error).toBeDefined();
    expect(error?.node_id).toBe("");
  });
});

describe("TC-ORC-O04-1 agent 节点缺 capability", () => {
  it("同时报 SCHEMA（required）与 O-04", () => {
    const dsl = validDsl();
    dsl.nodes = [
      { id: "start", type: "agent", agent: { agent_name: "x" } },
      { id: "done", type: "end" },
    ];
    dsl.edges = [{ from: "start", to: "done" }];

    const outcome = validateDslStructure(dsl);
    expect(outcome.ok).toBe(false);
    expect(errorsOf(outcome.errors, "SCHEMA").length).toBeGreaterThan(0);
    const error = pick(outcome.errors, "O-04", "start");
    expect(error).toBeDefined();
    expect(error?.code).toBe(20001);
  });

  it("整个 agent 字段缺失时同样报 O-04", () => {
    const dsl = validDsl();
    dsl.nodes = [
      { id: "start", type: "agent" },
      { id: "done", type: "end" },
    ];
    dsl.edges = [{ from: "start", to: "done" }];

    const outcome = validateDslStructure(dsl);
    expect(pick(outcome.errors, "O-04", "start")).toBeDefined();
  });
});

describe("TC-ORC-O05-1 引用不存在的智能体 / 能力", () => {
  it("报 rule_id=O-05，message 指明项目与环境", async () => {
    const resolver: CapabilityResolver = {
      exists: async () => false,
    };

    const outcome = await validateOrchestrationDsl(validDsl(), {
      scope: { project_id: "proj_x", environment_id: "env_dev", environment_name: "dev" },
      capabilities: resolver,
    });

    expect(outcome.valid).toBe(false);
    const error = pick(outcome.errors, "O-05");
    expect(error).toBeDefined();
    expect(error?.message).toContain("proj_x");
    expect(error?.message).toContain("dev");
    expect(error?.code).toBe(20001);
  });

  it("能力存在时通过", async () => {
    const resolver: CapabilityResolver = {
      exists: async () => true,
    };
    const outcome = await validateOrchestrationDsl(validDsl(), { capabilities: resolver });
    expect(outcome.valid).toBe(true);
    expect(outcome.errors).toEqual([]);
  });

  it("不注入能力解析端口时跳过 O-05（纯结构校验）", async () => {
    const outcome = await validateOrchestrationDsl(validDsl());
    expect(outcome.valid).toBe(true);
  });
});

describe("TC-ORC-O06-1 多个互不相连的起始子图", () => {
  it("报 rule_id=O-06", () => {
    const dsl = validDsl();
    dsl.nodes = [
      { id: "a", type: "agent", agent: { agent_name: "x", capability: "y" } },
      { id: "b", type: "agent", agent: { agent_name: "x", capability: "y" } },
      { id: "done", type: "end" },
    ];
    dsl.edges = [];

    const outcome = validateDslStructure(dsl);
    expect(outcome.ok).toBe(false);
    expect(pick(outcome.errors, "O-06")).toBeDefined();
  });
});

describe("表达式静态可解析性（编排契约 §3.3）", () => {
  it("TC-ORC-EXPR-VALID-1：未声明的 inputs 引用被报出（rule_id=EXPR）", () => {
    const dsl = validDsl();
    dsl.nodes = [
      {
        id: "start",
        type: "agent",
        agent: { agent_name: "x", capability: "y" },
        input_map: { order_id: "{{ inputs.missing }}" },
      },
      { id: "done", type: "end" },
    ];

    const outcome = validateDslStructure(dsl);
    expect(outcome.ok).toBe(false);
    const error = pick(outcome.errors, EXPRESSION_RULE_ID);
    expect(error).toBeDefined();
    expect(error?.message).toContain("inputs.missing");
  });

  it("TC-ORC-EXPR-VALID-2：未配对的插值被报出", () => {
    const dsl = validDsl();
    dsl.nodes = [
      {
        id: "start",
        type: "agent",
        agent: { agent_name: "x", capability: "y" },
        input_map: { order_id: "{{ inputs.order_id" },
      },
      { id: "done", type: "end" },
    ];

    const outcome = validateDslStructure(dsl);
    expect(pick(outcome.errors, EXPRESSION_RULE_ID)).toBeDefined();
  });

  it("TC-ORC-EXPR-VALID-3：jsonpath 表达式必须以 $ 开头", () => {
    const dsl = validDsl();
    dsl.nodes = [
      {
        id: "start",
        type: "transform",
        transform: { op: "jsonpath", expr: "a.b" },
      },
      { id: "done", type: "end" },
    ];
    dsl.edges = [{ from: "start", to: "done" }];

    const outcome = validateDslStructure(dsl);
    const error = pick(outcome.errors, EXPRESSION_RULE_ID);
    expect(error).toBeDefined();
    expect(error?.message).toContain("$");
  });
});

describe("结构不成立时的健壮性", () => {
  it("非对象的输入不抛错，只报 Schema 错误", () => {
    const outcome = validateDslStructure("不是对象");
    expect(outcome.ok).toBe(false);
    expect(outcome.errors.length).toBeGreaterThan(0);
  });

  it("nodes 不是数组时只报 Schema 错误", () => {
    const outcome = validateDslStructure({
      schema_version: "1.0",
      name: "x-flow",
      nodes: "不是数组",
      edges: [],
    });
    expect(outcome.ok).toBe(false);
    expect(errorsOf(outcome.errors, "SCHEMA").length).toBeGreaterThan(0);
  });

  it("edges 不是数组时只报 Schema 错误", () => {
    const outcome = validateDslStructure({
      schema_version: "1.0",
      name: "x-flow",
      nodes: [{ id: "a", type: "end" }],
      edges: "不是数组",
    });
    expect(outcome.ok).toBe(false);
    expect(errorsOf(outcome.errors, "SCHEMA").length).toBeGreaterThan(0);
  });

  it("nodes 里混入非对象元素时被忽略", () => {
    const outcome = validateDslStructure({
      schema_version: "1.0",
      name: "x-flow",
      nodes: ["不是对象", { id: "a", type: "end" }],
      edges: [],
    });
    expect(outcome.ok).toBe(false);
    expect(errorsOf(outcome.errors, "SCHEMA").length).toBeGreaterThan(0);
  });
});

describe("悬空边的 node_id 选取", () => {
  it("from 不存在但 to 存在时，报在 to 上", () => {
    const dsl = validDsl();
    dsl.edges = [{ from: "phantom", to: "done" }];
    const outcome = validateDslStructure(dsl);
    const error = pick(outcome.errors, "O-02");
    expect(error?.node_id).toBe("done");
  });

  it("两端都不存在时退回 from", () => {
    const dsl = validDsl();
    dsl.edges = [{ from: "phantom", to: "ghost" }];
    const outcome = validateDslStructure(dsl);
    const error = pick(outcome.errors, "O-02");
    expect(error?.node_id).toBe("phantom");
  });
});

describe("各类表达式位置的引用检查", () => {
  function dslWithNode(node: Record<string, unknown>): Record<string, unknown> {
    return {
      schema_version: "1.0",
      name: "x-flow",
      variables: { region: { type: "string" } },
      nodes: [node, { id: "done", type: "end" }],
      edges: [{ from: node.id as string, to: "done" }],
    };
  }

  it("TC-ORC-EXPR-VALID-4：output_map 里的未声明变量被报出", () => {
    const outcome = validateDslStructure(
      dslWithNode({
        id: "start",
        type: "agent",
        agent: { agent_name: "x", capability: "y" },
        output_map: { region: "{{ variables.missing }}" },
      }),
    );
    const error = pick(outcome.errors, EXPRESSION_RULE_ID);
    expect(error?.message).toContain("variables.missing");
  });

  it("已声明的变量引用通过", () => {
    const outcome = validateDslStructure(
      dslWithNode({
        id: "start",
        type: "agent",
        agent: { agent_name: "x", capability: "y" },
        output_map: { region: "{{ variables.region }}" },
      }),
    );
    expect(errorsOf(outcome.errors, EXPRESSION_RULE_ID)).toEqual([]);
  });

  it("TC-ORC-EXPR-VALID-5：condition 节点的 cases[].when 参与检查", () => {
    const outcome = validateDslStructure(
      dslWithNode({
        id: "start",
        type: "condition",
        expr: "{{ inputs.gone }}",
        cases: [{ when: "{{ variables.gone }}", to: "done" }],
      }),
    );
    const messages = errorsOf(outcome.errors, EXPRESSION_RULE_ID).map(
      (error) => (error as DslValidationError).message,
    );
    expect(messages.some((message) => message.includes("cases[0].when"))).toBe(true);
    expect(messages.some((message) => message.includes("expr"))).toBe(true);
  });

  it("TC-ORC-EXPR-VALID-6：transform 的 template 参与检查", () => {
    const outcome = validateDslStructure(
      dslWithNode({
        id: "start",
        type: "transform",
        transform: { op: "template", template: "{{ inputs.gone }}" },
      }),
    );
    const error = pick(outcome.errors, EXPRESSION_RULE_ID);
    expect(error?.message).toContain("transform.template");
  });

  it("TC-ORC-EXPR-VALID-7：subflow 的 input_map 参与检查", () => {
    const outcome = validateDslStructure(
      dslWithNode({
        id: "start",
        type: "subflow",
        subflow: { name: "child", input_map: { a: "{{ inputs.gone }}" } },
      }),
    );
    const error = pick(outcome.errors, EXPRESSION_RULE_ID);
    expect(error?.message).toContain("subflow.input_map.a");
  });

  it("TC-ORC-EXPR-VALID-8：边上的 condition 参与检查", () => {
    const dsl = validDsl();
    dsl.edges = [{ from: "start", to: "done", condition: "{{ inputs.gone }}" }];
    const outcome = validateDslStructure(dsl);
    const error = pick(outcome.errors, EXPRESSION_RULE_ID);
    expect(error?.message).toContain("edge(start → done).condition");
  });

  it("引用不存在的节点被报出", () => {
    const outcome = validateDslStructure(
      dslWithNode({
        id: "start",
        type: "agent",
        agent: { agent_name: "x", capability: "y" },
        input_map: { a: "{{ nodes.ghost.output.x }}" },
      }),
    );
    const error = pick(outcome.errors, EXPRESSION_RULE_ID);
    expect(error?.message).toContain("nodes.ghost");
  });

  it("引用存在的节点通过", () => {
    const outcome = validateDslStructure(
      dslWithNode({
        id: "start",
        type: "agent",
        agent: { agent_name: "x", capability: "y" },
        input_map: { a: "{{ nodes.done.output.x }}" },
      }),
    );
    expect(errorsOf(outcome.errors, EXPRESSION_RULE_ID)).toEqual([]);
  });

  it("TC-ORC-EXPR-VALID-9：jq 表达式不配平被报出", () => {
    const outcome = validateDslStructure(
      dslWithNode({
        id: "start",
        type: "transform",
        transform: { op: "jq", expr: ".a | select(.b > 1" },
      }),
    );
    const error = pick(outcome.errors, EXPRESSION_RULE_ID);
    expect(error?.message).toContain("jq");
  });
});

describe("错误定位与 20001 的 details.errors[] 结构", () => {
  it("平台规则的 path 指向出错位置（JSON Pointer）", () => {
    const dsl = validDsl();
    dsl.nodes = [
      { id: "a", type: "agent", agent: { agent_name: "x", capability: "y" } },
      { id: "b", type: "agent", agent: { agent_name: "x" } },
      { id: "done", type: "end" },
    ];
    dsl.edges = [{ from: "a", to: "b" }];

    const outcome = validateDslStructure(dsl);
    const error = pick(outcome.errors, "O-04");
    expect(error?.path).toBe("/nodes/1/agent");
  });

  it("Schema 的 required 错误的 path 补上缺失字段名", () => {
    const dsl = validDsl();
    dsl.nodes = [
      { id: "start", type: "agent", agent: { agent_name: "x" } },
      { id: "done", type: "end" },
    ];

    const outcome = validateDslStructure(dsl);
    const error = pick(outcome.errors, "SCHEMA");
    expect(error?.path).toBe("/nodes/0/agent/capability");
  });

  it("悬空边的 path 指向边", () => {
    const dsl = validDsl();
    dsl.nodes = [
      { id: "rule_edge", type: "agent", agent: { agent_name: "x", capability: "y" } },
      { id: "done", type: "end" },
    ];
    dsl.edges = [{ from: "rule_edge", to: "rule_edg" }];

    const outcome = validateDslStructure(dsl);
    expect(pick(outcome.errors, "O-02")?.path).toBe("/edges/0");
  });

  it("toErrorDetails 恰好产出码表登记的四项字段", () => {
    const dsl = validDsl();
    dsl.nodes = [{ id: "start", type: "agent", agent: { agent_name: "x" } }];

    const outcome = validateDslStructure(dsl);
    const details = toErrorDetails(outcome.errors);
    expect(details.length).toBeGreaterThan(0);
    for (const detail of details) {
      expect(Object.keys(detail).sort()).toEqual(["code", "keyword", "message", "path"]);
      expect(typeof detail.path).toBe("string");
      expect(typeof detail.keyword).toBe("string");
      expect(typeof detail.message).toBe("string");
      expect(typeof detail.code).toBe("number");
    }
  });
});

describe("validateOrchestrationDsl 的整体行为", () => {
  it("结构不合法时直接返回结构错误，不做 O-05", async () => {
    const resolver: CapabilityResolver = {
      exists: async () => true,
    };
    const outcome = await validateOrchestrationDsl(
      { schema_version: "1.0", name: "x-flow", nodes: [], edges: [] },
      { capabilities: resolver },
    );
    expect(outcome.valid).toBe(false);
    expect(outcome.errors.length).toBeGreaterThan(0);
  });

  it("agent 节点缺 capability 时 O-05 不重复报", async () => {
    const resolver: CapabilityResolver = {
      exists: async () => false,
    };
    const outcome = await validateOrchestrationDsl(
      {
        schema_version: "1.0",
        name: "x-flow",
        nodes: [
          { id: "start", type: "agent" },
          { id: "done", type: "end" },
        ],
        edges: [{ from: "start", to: "done" }],
      },
      { capabilities: resolver },
    );
    expect(errorsOf(outcome.errors, "O-05")).toEqual([]);
    expect(errorsOf(outcome.errors, "O-04")).toHaveLength(1);
  });
});
