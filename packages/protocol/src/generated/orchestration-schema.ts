// --------------------------------------------------------------------------
// 本文件由代码生成器自动生成 —— **禁止手工编辑**（ES-03）。
// 生成器：tools/codegen/orchestration-schema.ts
// 真源：  docs/contracts/orchestration.schema.json
// --------------------------------------------------------------------------

/* eslint-disable */

/** 运行时校验用的最小 JSON Schema 描述（结构由真源保证，这里只做类型标注）。 */
export interface OrchestrationJsonSchemaObject {
  readonly [key: string]: unknown;
}

export const ORCHESTRATION_DSL_SCHEMA_ID = "https://agentvisor.dev/schemas/orchestration/1.0/orchestration.schema.json";
export const ORCHESTRATION_DSL_SCHEMA_VERSION = "1.0";

/**
 * 编排 DSL 的 JSON Schema 原件（draft 2020-12）。
 * 运行时校验（Ajv）必须使用**这份**原件，不要另写一份副本（ES-05）。
 */
export const ORCHESTRATION_DSL_SCHEMA: OrchestrationJsonSchemaObject = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://agentvisor.dev/schemas/orchestration/1.0/orchestration.schema.json",
  "title": "AgentVisor 编排 DSL",
  "description": "平台只负责 DSL 的定义、校验与执行态展示；实际执行由 Temporal Workflow 承载（ADR-0004）。DSL 描述业务意图，不暴露 Temporal 概念。",
  "type": "object",
  "required": [
    "schema_version",
    "name",
    "nodes",
    "edges"
  ],
  "additionalProperties": false,
  "properties": {
    "schema_version": {
      "type": "string",
      "enum": [
        "1.0"
      ]
    },
    "name": {
      "type": "string",
      "pattern": "^[a-z][a-z0-9_-]{1,63}$"
    },
    "description": {
      "type": "string",
      "maxLength": 1024
    },
    "variables": {
      "description": "编排级变量声明，运行时由 inputs 注入。",
      "type": "object",
      "additionalProperties": {
        "type": "object"
      }
    },
    "inputs": {
      "description": "编排入口参数定义。",
      "type": "object",
      "additionalProperties": {
        "type": "object"
      }
    },
    "nodes": {
      "type": "array",
      "minItems": 1,
      "maxItems": 200,
      "items": {
        "type": "object",
        "required": [
          "id",
          "type"
        ],
        "additionalProperties": false,
        "properties": {
          "id": {
            "type": "string",
            "pattern": "^[a-z][a-z0-9_]{0,63}$"
          },
          "type": {
            "type": "string",
            "enum": [
              "agent",
              "condition",
              "parallel",
              "human_approval",
              "delay",
              "transform",
              "subflow",
              "end"
            ]
          },
          "label": {
            "type": "string",
            "maxLength": 128
          },
          "agent": {
            "description": "type=agent 时必填。引用目标智能体。",
            "type": "object",
            "required": [
              "agent_name",
              "capability"
            ],
            "additionalProperties": false,
            "properties": {
              "agent_name": {
                "type": "string"
              },
              "agent_id": {
                "description": "指定版本时填写。留空则按灰度权重路由到当前环境的 enabled 部署。",
                "type": "string"
              },
              "version": {
                "type": "string"
              },
              "capability": {
                "type": "string"
              }
            }
          },
          "input_map": {
            "description": "输入映射。键为能力入参名，值为表达式。",
            "type": "object",
            "additionalProperties": {
              "type": "string"
            }
          },
          "output_map": {
            "description": "输出提取。键为输出变量名，值为表达式。",
            "type": "object",
            "additionalProperties": {
              "type": "string"
            }
          },
          "expr": {
            "description": "type=condition 时必填。条件表达式。",
            "type": "string",
            "maxLength": 4096
          },
          "branches": {
            "description": "type=condition 时可选。条件分支名到目标节点 id 的映射。",
            "type": "object",
            "additionalProperties": {
              "type": "string"
            }
          },
          "cases": {
            "description": "type=condition 时可选。显式分支列表，优先于 branches。",
            "type": "array",
            "items": {
              "type": "object",
              "required": [
                "when",
                "to"
              ],
              "additionalProperties": false,
              "properties": {
                "when": {
                  "type": "string"
                },
                "to": {
                  "type": "string"
                }
              }
            }
          },
          "parallel_branches": {
            "description": "type=parallel 时必填。并行分支，每个分支是一条子图（边集合）。",
            "type": "array",
            "minItems": 2,
            "maxItems": 20,
            "items": {
              "type": "object",
              "required": [
                "id"
              ],
              "additionalProperties": false,
              "properties": {
                "id": {
                  "type": "string"
                },
                "nodes": {
                  "type": "array",
                  "items": {
                    "type": "string"
                  }
                },
                "edges": {
                  "type": "array",
                  "items": {
                    "type": "string"
                  }
                }
              }
            }
          },
          "aggregation": {
            "description": "type=parallel 时可选。并行分支结果的聚合策略。",
            "type": "string",
            "enum": [
              "all",
              "any",
              "collect"
            ]
          },
          "assignee": {
            "description": "type=human_approval 时必填。审批人（OIDC sub）。",
            "type": "string"
          },
          "approval_timeout_ms": {
            "type": "integer",
            "minimum": 1000,
            "maximum": 604800000
          },
          "delay_ms": {
            "description": "type=delay 时必填。",
            "type": "integer",
            "minimum": 0,
            "maximum": 604800000
          },
          "transform": {
            "description": "type=transform 时必填。数据变换表达式或内置算子。",
            "type": "object",
            "required": [
              "op"
            ],
            "additionalProperties": false,
            "properties": {
              "op": {
                "type": "string",
                "enum": [
                  "jsonpath",
                  "template",
                  "jq"
                ]
              },
              "expr": {
                "type": "string"
              },
              "template": {
                "type": "string"
              }
            }
          },
          "subflow": {
            "description": "type=subflow 时必填。引用的编排名。",
            "type": "object",
            "required": [
              "name"
            ],
            "additionalProperties": false,
            "properties": {
              "name": {
                "type": "string"
              },
              "input_map": {
                "type": "object",
                "additionalProperties": {
                  "type": "string"
                }
              }
            }
          },
          "retry": {
            "type": "object",
            "additionalProperties": false,
            "properties": {
              "max_attempts": {
                "type": "integer",
                "minimum": 1,
                "maximum": 10,
                "default": 1
              },
              "backoff_ms": {
                "type": "integer",
                "minimum": 0,
                "maximum": 600000,
                "default": 1000
              },
              "backoff_multiplier": {
                "type": "number",
                "minimum": 1,
                "maximum": 10,
                "default": 2
              },
              "max_backoff_ms": {
                "type": "integer",
                "minimum": 0,
                "maximum": 3600000
              },
              "retry_on": {
                "type": "array",
                "items": {
                  "type": "integer"
                },
                "description": "可重试的平台错误码白名单。空数组表示仅重试 retryable=true 的码。"
              }
            }
          },
          "timeout_ms": {
            "type": "integer",
            "minimum": 100,
            "maximum": 86400000
          },
          "compensate_with": {
            "description": "失败时执行的补偿节点 id。",
            "type": "string"
          },
          "allow_dangerous": {
            "description": "type=agent 且目标能力标记 dangerous 时，必须显式置 true 才能执行。",
            "type": "boolean",
            "default": false
          }
        }
      }
    },
    "edges": {
      "type": "array",
      "maxItems": 500,
      "items": {
        "type": "object",
        "required": [
          "from",
          "to"
        ],
        "additionalProperties": false,
        "properties": {
          "from": {
            "type": "string"
          },
          "to": {
            "type": "string"
          },
          "condition": {
            "description": "边上的条件表达式。为空表示无条件流转。",
            "type": "string"
          },
          "label": {
            "type": "string",
            "maxLength": 64
          }
        }
      }
    },
    "timeout_ms": {
      "type": "integer",
      "minimum": 1000,
      "maximum": 86400000
    },
    "retry": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "max_attempts": {
          "type": "integer",
          "minimum": 1,
          "maximum": 10,
          "default": 2
        },
        "backoff_ms": {
          "type": "integer",
          "minimum": 0,
          "maximum": 600000,
          "default": 1000
        }
      }
    },
    "metadata": {
      "type": "object"
    }
  },
  "x-platform-rules": [
    {
      "id": "O-01",
      "title": "图中不得有环",
      "expression": "graph_is_acyclic(nodes, edges)",
      "error_code": 20001,
      "reason": "DAG 校验由平台编排服务执行，JSON Schema 不做图算法。"
    },
    {
      "id": "O-02",
      "title": "所有边的 from/to 必须指向存在的节点",
      "expression": "all(e.from in node_ids && e.to in node_ids)",
      "error_code": 20001
    },
    {
      "id": "O-03",
      "title": "必须且只能有一个 end 节点（可多个但至少一个）",
      "expression": "count(nodes where type == 'end') >= 1",
      "error_code": 20001
    },
    {
      "id": "O-04",
      "title": "type=agent 的节点必须声明 agent.agent_name 与 agent.capability",
      "expression": "all(n.type == 'agent' => n.agent != null && n.agent.capability != null)",
      "error_code": 20001
    },
    {
      "id": "O-05",
      "title": "type=agent 引用的 agent_name + capability 必须存在于目标项目已部署的智能体中",
      "expression": "resolve(n.agent) exists in deployments(project, environment)",
      "error_code": 20001
    },
    {
      "id": "O-06",
      "title": "入口节点集合 = 入度为 0 的节点",
      "expression": "entry_nodes = nodes with indegree == 0",
      "error_code": 20001
    },
    {
      "id": "O-07",
      "title": "已保存的 DSL 不可修改",
      "expression": "saved_dsl == submitted_dsl",
      "error_code": 10001,
      "reason": "DSL 版本即 workflow 版本（ADR-0017）：同一 workflow type 的判定逻辑必须与历史重放一致，因此已保存的 DSL 只能整体新建，不能就地修改。O-07 是操作层错误，与 O-01 ~ O-06 的 DSL 内容校验失败（20001）不同。"
    }
  ]
};

// ---------------------------------------------------------------- 类型投影
//
// 以下类型由上面的 JSON Schema 机械转换而来，只表达**结构形状**；
// 取值范围、pattern、条件必填（if/then）等约束一律以 JSON Schema 原件为准。

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslVariablesAdditional {
  [key: string]: unknown;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslVariables {
  [key: string]: OrchestrationDslVariablesAdditional;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslInputsAdditional {
  [key: string]: unknown;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslInputs {
  [key: string]: OrchestrationDslInputsAdditional;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslNodesItemAgent {
  "agent_name": string;
  "agent_id"?: string;
  "version"?: string;
  "capability": string;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslNodesItemInputMap {
  [key: string]: string;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslNodesItemOutputMap {
  [key: string]: string;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslNodesItemBranches {
  [key: string]: string;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslNodesItemCasesItem {
  "when": string;
  "to": string;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslNodesItemParallelBranchesItem {
  "id": string;
  "nodes"?: readonly string[];
  "edges"?: readonly string[];
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslNodesItemTransform {
  "op": "jsonpath" | "template" | "jq";
  "expr"?: string;
  "template"?: string;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslNodesItemSubflowInputMap {
  [key: string]: string;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslNodesItemSubflow {
  "name": string;
  "input_map"?: OrchestrationDslNodesItemSubflowInputMap;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslNodesItemRetry {
  "max_attempts"?: number;
  "backoff_ms"?: number;
  "backoff_multiplier"?: number;
  "max_backoff_ms"?: number;
  "retry_on"?: readonly number[];
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslNodesItem {
  "id": string;
  "type": "agent" | "condition" | "parallel" | "human_approval" | "delay" | "transform" | "subflow" | "end";
  "label"?: string;
  "agent"?: OrchestrationDslNodesItemAgent;
  "input_map"?: OrchestrationDslNodesItemInputMap;
  "output_map"?: OrchestrationDslNodesItemOutputMap;
  "expr"?: string;
  "branches"?: OrchestrationDslNodesItemBranches;
  "cases"?: readonly OrchestrationDslNodesItemCasesItem[];
  "parallel_branches"?: readonly OrchestrationDslNodesItemParallelBranchesItem[];
  "aggregation"?: "all" | "any" | "collect";
  "assignee"?: string;
  "approval_timeout_ms"?: number;
  "delay_ms"?: number;
  "transform"?: OrchestrationDslNodesItemTransform;
  "subflow"?: OrchestrationDslNodesItemSubflow;
  "retry"?: OrchestrationDslNodesItemRetry;
  "timeout_ms"?: number;
  "compensate_with"?: string;
  "allow_dangerous"?: boolean;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslEdgesItem {
  "from": string;
  "to": string;
  "condition"?: string;
  "label"?: string;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslRetry {
  "max_attempts"?: number;
  "backoff_ms"?: number;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDslMetadata {
  [key: string]: unknown;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/orchestration.schema.json`。 */
export interface OrchestrationDsl {
  "schema_version": "1.0";
  "name": string;
  "description"?: string;
  "variables"?: OrchestrationDslVariables;
  "inputs"?: OrchestrationDslInputs;
  "nodes": readonly OrchestrationDslNodesItem[];
  "edges": readonly OrchestrationDslEdgesItem[];
  "timeout_ms"?: number;
  "retry"?: OrchestrationDslRetry;
  "metadata"?: OrchestrationDslMetadata;
}

