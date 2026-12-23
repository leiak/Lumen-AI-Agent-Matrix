// --------------------------------------------------------------------------
// 本文件由代码生成器自动生成 —— **禁止手工编辑**（ES-03）。
// 生成器：tools/codegen/manifest-schema.ts
// 真源：  docs/contracts/agent-manifest.schema.json
// --------------------------------------------------------------------------

/* eslint-disable */

/** 运行时校验用的最小 JSON Schema 描述（结构由真源保证，这里只做类型标注）。 */
export interface JsonSchemaObject {
  readonly [key: string]: unknown;
}

export const AGENT_MANIFEST_SCHEMA_ID = "https://agentvisor.dev/schemas/agent-manifest/1.1/agent-manifest.schema.json";
export const AGENT_MANIFEST_SCHEMA_VERSION = "1.0";

/**
 * 智能体 Manifest 的 JSON Schema 原件（draft 2020-12）。
 * 运行时校验（Ajv）必须使用**这份**原件，不要另写一份副本（ES-05）。
 */
export const AGENT_MANIFEST_SCHEMA: JsonSchemaObject = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://agentvisor.dev/schemas/agent-manifest/1.1/agent-manifest.schema.json",
  "title": "AgentManifest",
  "description": "AgentVisor 智能体注册清单。平台以此为唯一准真源校验注册请求。schema_version 1.1 新增 runtime.contract_mode、auth.secret_ref、dependencies[]、resources.capability_max_concurrency。",
  "type": "object",
  "required": [
    "schema_version",
    "agent",
    "project",
    "runtime",
    "auth",
    "capabilities",
    "resources",
    "observability",
    "health"
  ],
  "additionalProperties": false,
  "properties": {
    "schema_version": {
      "description": "Manifest 规范版本。平台同时支持 1.0 与 1.1；1.0 视为 native 模式且 auth 不使用 secret_ref。",
      "type": "string",
      "enum": [
        "1.0",
        "1.1"
      ]
    },
    "agent": {
      "type": "object",
      "required": [
        "name",
        "display_name",
        "type",
        "version",
        "description"
      ],
      "additionalProperties": false,
      "properties": {
        "name": {
          "description": "智能体唯一名。唯一性作用域为租户（大小写不敏感）。",
          "type": "string",
          "pattern": "^[a-z][a-z0-9-]{1,63}$",
          "maxLength": 64
        },
        "display_name": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        },
        "type": {
          "description": "智能体类型。决定控制台图标、默认能力集与可用的 adapter profile。",
          "type": "string",
          "enum": [
            "llm_agent",
            "workflow_agent",
            "api_agent",
            "rpa_agent",
            "human_agent",
            "tool_agent"
          ]
        },
        "version": {
          "description": "SemVer。MAJOR 变更必须为破坏性且需 allow_breaking=true。",
          "type": "string",
          "pattern": "^\\d+\\.\\d+\\.\\d+(-[0-9A-Za-z.-]+)?$"
        },
        "description": {
          "type": "string",
          "maxLength": 1024
        },
        "vendor": {
          "type": "string",
          "maxLength": 128
        },
        "tags": {
          "type": "array",
          "items": {
            "type": "string",
            "maxLength": 32
          },
          "maxItems": 20
        },
        "owner_team": {
          "description": "负责团队标识，用于告警路由与成本归集。",
          "type": "string",
          "maxLength": 64
        }
      }
    },
    "project": {
      "type": "object",
      "required": [
        "project_id",
        "environment"
      ],
      "additionalProperties": false,
      "properties": {
        "project_id": {
          "description": "注册目标项目。",
          "type": "string",
          "pattern": "^prj_[0-9A-HJKMNP-TV-Z]{26}$"
        },
        "environment": {
          "description": "环境名（非 id）。注册时平台按 (project_id, environment) upsert 解析为 environment_id。内置环境 dev/test/staging/prod，但允许自定义。",
          "type": "string",
          "pattern": "^[a-z][a-z0-9_-]{1,31}$"
        }
      }
    },
    "runtime": {
      "type": "object",
      "required": [
        "protocol",
        "contract_mode",
        "base_url",
        "invoke_path",
        "health_path",
        "streaming",
        "async_task",
        "timeout_ms"
      ],
      "additionalProperties": false,
      "properties": {
        "protocol": {
          "description": "传输协议。",
          "type": "string",
          "enum": [
            "http",
            "https",
            "grpc",
            "ws",
            "mq"
          ]
        },
        "contract_mode": {
          "description": "接入模式。native = 智能体原生实现 AgentVisor 契约（新接入唯一允许）；adapted = 存量系统，由平台 adapter 负责协议转换。详见 ADR-0007。",
          "type": "string",
          "enum": [
            "native",
            "adapted"
          ]
        },
        "adapter": {
          "description": "contract_mode=adapted 时必填，指向平台侧适配器实现标识。",
          "type": "string",
          "pattern": "^[a-z][a-z0-9_-]{1,63}$"
        },
        "adapter_config": {
          "description": "适配器私有配置。内容由 adapter profile 定义，平台不做通用校验。",
          "type": "object"
        },
        "base_url": {
          "description": "智能体基础地址。prod 环境强制 https。",
          "type": "string",
          "format": "uri",
          "pattern": "^https?://",
          "maxLength": 2048
        },
        "invoke_path": {
          "type": "string",
          "pattern": "^/",
          "maxLength": 512
        },
        "health_path": {
          "type": "string",
          "pattern": "^/",
          "maxLength": 512
        },
        "streaming": {
          "description": "运行时是否支持流式。为能力级 supports_stream 的上界。",
          "type": "boolean"
        },
        "async_task": {
          "description": "运行时是否支持异步任务。为能力级 supports_async 的上界。",
          "type": "boolean"
        },
        "timeout_ms": {
          "description": "默认超时。平台实际超时取 min(manifest.timeout_ms, options.timeout_ms, 部署配置)。",
          "type": "integer",
          "minimum": 100,
          "maximum": 600000
        },
        "max_payload_bytes": {
          "type": "integer",
          "minimum": 1024,
          "maximum": 10485760
        }
      }
    },
    "auth": {
      "description": "平台调用智能体时使用的出向认证方式。密钥本身不入 Manifest，只填 secret_ref 引用。",
      "type": "object",
      "required": [
        "type"
      ],
      "additionalProperties": false,
      "properties": {
        "type": {
          "type": "string",
          "enum": [
            "api_key",
            "oauth2",
            "mtls",
            "none"
          ]
        },
        "header": {
          "description": "api_key 模式下承载密钥的请求头名。",
          "type": "string",
          "pattern": "^[A-Za-z0-9-]{1,64}$"
        },
        "secret_ref": {
          "description": "密钥引用。格式 secret://<scope>/<id>/<name>，scope ∈ platform|tenant|project|environment|deployment。",
          "type": "string",
          "pattern": "^secret://(platform|tenant|project|environment|deployment)/[A-Za-z0-9_.:-]+/[A-Za-z0-9_.:-]+$"
        },
        "token_url": {
          "description": "oauth2 模式的令牌端点。",
          "type": "string",
          "format": "uri",
          "pattern": "^https?://"
        },
        "scopes": {
          "type": "array",
          "items": {
            "type": "string",
            "maxLength": 128
          },
          "maxItems": 32
        },
        "ca_ref": {
          "description": "mtls 模式下的 CA 证书引用。",
          "type": "string",
          "pattern": "^secret://[A-Za-z0-9_.:-]+/[A-Za-z0-9_.:-]+/[A-Za-z0-9_.:-]+$"
        }
      },
      "oneOf": [
        {
          "title": "api_key",
          "required": [
            "type",
            "header"
          ],
          "properties": {
            "type": {
              "const": "api_key"
            }
          }
        },
        {
          "title": "oauth2",
          "required": [
            "type",
            "token_url"
          ],
          "properties": {
            "type": {
              "const": "oauth2"
            }
          }
        },
        {
          "title": "mtls",
          "required": [
            "type"
          ],
          "properties": {
            "type": {
              "const": "mtls"
            }
          }
        },
        {
          "title": "none",
          "required": [
            "type"
          ],
          "properties": {
            "type": {
              "const": "none"
            }
          }
        }
      ]
    },
    "capabilities": {
      "description": "能力声明。至少 1 个。name 在本 Manifest 内唯一。",
      "type": "array",
      "minItems": 1,
      "maxItems": 50,
      "items": {
        "type": "object",
        "required": [
          "name",
          "description",
          "input_schema",
          "output_schema",
          "supports_stream",
          "supports_async"
        ],
        "additionalProperties": false,
        "properties": {
          "name": {
            "type": "string",
            "pattern": "^[a-z][a-z0-9_]{1,63}$",
            "maxLength": 64
          },
          "description": {
            "type": "string",
            "maxLength": 512
          },
          "input_schema": {
            "description": "JSON Schema，type 必须为 object。",
            "type": "object",
            "required": [
              "type"
            ],
            "properties": {
              "type": {
                "const": "object"
              }
            }
          },
          "output_schema": {
            "description": "JSON Schema，type 必须为 object。",
            "type": "object",
            "required": [
              "type"
            ],
            "properties": {
              "type": {
                "const": "object"
              }
            }
          },
          "supports_stream": {
            "type": "boolean"
          },
          "supports_async": {
            "type": "boolean"
          },
          "tags": {
            "type": "array",
            "items": {
              "type": "string",
              "maxLength": 32
            },
            "maxItems": 20
          },
          "dangerous": {
            "description": "标记为高危操作。控制台调用前需二次确认，编排中需显式 allow_dangerous。",
            "type": "boolean",
            "default": false
          }
        }
      }
    },
    "dependencies": {
      "description": "声明对其他智能体的业务依赖。用于拓扑图 depends_on 边（kind=business_dep）。runtime_dep 边由调用链自动反填，不需声明。",
      "type": "array",
      "maxItems": 50,
      "items": {
        "type": "object",
        "required": [
          "agent_name",
          "capability"
        ],
        "additionalProperties": false,
        "properties": {
          "agent_name": {
            "description": "被依赖的智能体名（同租户内）。",
            "type": "string",
            "pattern": "^[a-z][a-z0-9-]{1,63}$"
          },
          "capability": {
            "description": "被依赖的能力名。",
            "type": "string",
            "pattern": "^[a-z][a-z0-9_]{1,63}$"
          },
          "optional": {
            "type": "boolean",
            "default": false
          }
        }
      }
    },
    "resources": {
      "type": "object",
      "required": [
        "max_concurrency",
        "rate_limit_qps"
      ],
      "additionalProperties": false,
      "properties": {
        "max_concurrency": {
          "description": "实例级并发上限。",
          "type": "integer",
          "minimum": 1,
          "maximum": 10000
        },
        "rate_limit_qps": {
          "description": "智能体自述的建议 QPS，0 表示不声明。平台实际限流取 min(本值, 项目级 QPS)。",
          "type": "integer",
          "minimum": 0,
          "maximum": 100000
        },
        "capability_max_concurrency": {
          "description": "能力级并发上限覆盖，键为能力名。",
          "type": "object",
          "propertyNames": {
            "pattern": "^[a-z][a-z0-9_]{1,63}$"
          },
          "additionalProperties": {
            "type": "integer",
            "minimum": 1,
            "maximum": 10000
          }
        },
        "max_payload_bytes": {
          "type": "integer",
          "minimum": 1024,
          "maximum": 10485760
        }
      }
    },
    "observability": {
      "type": "object",
      "required": [
        "log_report",
        "metrics_report",
        "trace_propagation"
      ],
      "additionalProperties": false,
      "properties": {
        "log_report": {
          "description": "声明为 true 时，智能体必须通过 OTel Collector / Loki 直连上报日志，不经平台 API。",
          "type": "boolean"
        },
        "metrics_report": {
          "description": "声明为 true 时，智能体必须通过 Prometheus remote-write 直连上报指标。",
          "type": "boolean"
        },
        "trace_propagation": {
          "description": "声明为 true 时，智能体必须把内部 span 上报到平台 OTel OTLP 端点，并回传 traceparent。",
          "type": "boolean"
        },
        "otel_endpoint": {
          "description": "OTLP 上报端点。留空则使用平台下发的默认值。",
          "type": "string",
          "pattern": "^https?://"
        }
      }
    },
    "health": {
      "type": "object",
      "required": [
        "heartbeat_interval_sec",
        "offline_timeout_sec"
      ],
      "additionalProperties": false,
      "properties": {
        "heartbeat_interval_sec": {
          "type": "integer",
          "minimum": 10,
          "maximum": 300
        },
        "offline_timeout_sec": {
          "description": "超过该时长未收到心跳即判定离线。必须 >= heartbeat_interval_sec * 2。",
          "type": "integer",
          "minimum": 20,
          "maximum": 900
        }
      }
    },
    "lifecycle": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "deprecate_after": {
          "description": "计划废弃日期。",
          "type": "string",
          "format": "date"
        },
        "retire_after": {
          "description": "计划下线日期。到期后版本转 retired，调用返回 20010。",
          "type": "string",
          "format": "date"
        }
      }
    },
    "metadata": {
      "description": "扩展字段。平台原样存储，不参与校验。",
      "type": "object"
    }
  },
  "allOf": [
    {
      "$comment": "R-02 auth.type=none 仅允许非 prod 环境",
      "if": {
        "properties": {
          "auth": {
            "properties": {
              "type": {
                "const": "none"
              }
            },
            "required": [
              "type"
            ]
          }
        },
        "required": [
          "auth"
        ]
      },
      "then": {
        "properties": {
          "project": {
            "properties": {
              "environment": {
                "not": {
                  "const": "prod"
                }
              }
            }
          }
        }
      }
    },
    {
      "$comment": "R-04 runtime.streaming=false ⇒ 所有 capability.supports_stream=false",
      "if": {
        "properties": {
          "runtime": {
            "properties": {
              "streaming": {
                "const": false
              }
            },
            "required": [
              "streaming"
            ]
          }
        },
        "required": [
          "runtime"
        ]
      },
      "then": {
        "properties": {
          "capabilities": {
            "items": {
              "properties": {
                "supports_stream": {
                  "const": false
                }
              }
            }
          }
        }
      }
    },
    {
      "$comment": "R-05 runtime.async_task=false ⇒ 所有 capability.supports_async=false",
      "if": {
        "properties": {
          "runtime": {
            "properties": {
              "async_task": {
                "const": false
              }
            },
            "required": [
              "async_task"
            ]
          }
        },
        "required": [
          "runtime"
        ]
      },
      "then": {
        "properties": {
          "capabilities": {
            "items": {
              "properties": {
                "supports_async": {
                  "const": false
                }
              }
            }
          }
        }
      }
    },
    {
      "$comment": "R-06 contract_mode=adapted ⇒ 必须声明 adapter",
      "if": {
        "properties": {
          "runtime": {
            "properties": {
              "contract_mode": {
                "const": "adapted"
              }
            },
            "required": [
              "contract_mode"
            ]
          }
        },
        "required": [
          "runtime"
        ]
      },
      "then": {
        "properties": {
          "runtime": {
            "required": [
              "adapter"
            ]
          }
        }
      }
    },
    {
      "$comment": "R-08 prod 环境强制 https",
      "if": {
        "properties": {
          "project": {
            "properties": {
              "environment": {
                "const": "prod"
              }
            },
            "required": [
              "environment"
            ]
          }
        },
        "required": [
          "project"
        ]
      },
      "then": {
        "properties": {
          "runtime": {
            "properties": {
              "base_url": {
                "pattern": "^https://"
              }
            }
          }
        }
      }
    },
    {
      "$comment": "R-12 schema_version=1.1 ⇒ 出向认证必须引用 secret_ref",
      "if": {
        "properties": {
          "schema_version": {
            "const": "1.1"
          }
        },
        "required": [
          "schema_version"
        ]
      },
      "then": {
        "properties": {
          "auth": {
            "oneOf": [
              {
                "title": "api_key",
                "required": [
                  "secret_ref"
                ],
                "properties": {
                  "type": {
                    "const": "api_key"
                  }
                }
              },
              {
                "title": "oauth2",
                "required": [
                  "secret_ref"
                ],
                "properties": {
                  "type": {
                    "const": "oauth2"
                  }
                }
              },
              {
                "title": "mtls",
                "required": [
                  "secret_ref"
                ],
                "properties": {
                  "type": {
                    "const": "mtls"
                  }
                }
              },
              {
                "title": "none",
                "properties": {
                  "type": {
                    "const": "none"
                  }
                }
              }
            ]
          }
        }
      }
    }
  ],
  "x-platform-rules": [
    {
      "id": "R-01",
      "title": "offline_timeout_sec >= heartbeat_interval_sec * 2",
      "expression": "health.offline_timeout_sec >= health.heartbeat_interval_sec * 2",
      "error_code": 20001,
      "reason": "JSON Schema 无法跨字段比较，由平台校验器补充。",
      "sample": "invalid-platform-rules/invalid-offline-timeout-too-small-20001.json"
    },
    {
      "id": "R-02",
      "title": "auth.type=none 仅允许非 prod 环境",
      "expression": "auth.type == 'none' => project.environment != 'prod'",
      "error_code": 20001,
      "sample": "invalid/invalid-auth-none-in-prod-20001.json"
    },
    {
      "id": "R-03",
      "title": "capabilities[].name 在本 Manifest 内唯一",
      "expression": "unique(capabilities[].name)",
      "error_code": 20006,
      "sample": "invalid-platform-rules/invalid-duplicate-capability-name-20006.json"
    },
    {
      "id": "R-04",
      "title": "runtime.streaming=false ⇒ 所有 capability.supports_stream=false",
      "expression": "runtime.streaming == false => all(capabilities[].supports_stream == false)",
      "error_code": 20001,
      "sample": "invalid/invalid-streaming-false-but-cap-stream-true-20001.json"
    },
    {
      "id": "R-05",
      "title": "runtime.async_task=false ⇒ 所有 capability.supports_async=false",
      "expression": "runtime.async_task == false => all(capabilities[].supports_async == false)",
      "error_code": 20001,
      "sample": "invalid/invalid-async-false-but-cap-async-true-20001.json"
    },
    {
      "id": "R-06",
      "title": "contract_mode=adapted ⇒ 必须声明 runtime.adapter",
      "expression": "runtime.contract_mode == 'adapted' => runtime.adapter != null",
      "error_code": 20015,
      "sample": "invalid/invalid-contract-mode-adapted-without-adapter-20015.json"
    },
    {
      "id": "R-07",
      "title": "runtime.base_url 协议与 runtime.protocol 一致",
      "expression": "runtime.protocol == 'https' => base_url startsWith 'https://'; runtime.protocol == 'http' => base_url startsWith 'http://'",
      "error_code": 20001,
      "sample": "invalid-platform-rules/invalid-protocol-mismatch-20001.json"
    },
    {
      "id": "R-08",
      "title": "prod 环境强制 https",
      "expression": "project.environment == 'prod' => runtime.base_url startsWith 'https://'",
      "error_code": 20001,
      "sample": "invalid/invalid-prod-with-http-url-20001.json"
    },
    {
      "id": "R-09",
      "title": "dependencies[].agent_name 不得等于 agent.name（禁止自依赖）",
      "expression": "all(d.agent_name != agent.name)",
      "error_code": 20017,
      "sample": "invalid-platform-rules/invalid-self-dependency-20017.json"
    },
    {
      "id": "R-10",
      "title": "同租户内 agent.name 唯一（大小写不敏感）",
      "expression": "unique(tenant_id, lower(agent.name))",
      "error_code": 20005,
      "sample": "invalid-platform-rules/invalid-agent-name-conflict-20005.json",
      "extra_samples": [
        "invalid-platform-rules/invalid-agent-name-conflict-peer-20005.json"
      ]
    },
    {
      "id": "R-11",
      "title": "dependencies[].capability 必须存在于目标智能体已声明的能力中",
      "expression": "all(d.capability in capabilities_of(d.agent_name))",
      "error_code": 20017,
      "reason": "跨智能体的能力解析依赖目标智能体的已注册版本，JSON Schema 无法跨对象校验。",
      "sample": "invalid-platform-rules/invalid-dependency-capability-missing-20017.json"
    },
    {
      "id": "R-12",
      "title": "schema_version=1.1 ⇒ 出向认证必须引用 secret_ref",
      "expression": "schema_version == '1.1' => (auth.type == 'none') or (auth.secret_ref != null)",
      "error_code": 20001,
      "reason": "版本差异必须由 schema 表达：1.1 的 auth 是引用式（必带 secret_ref），1.0 是承载式（可省略，由平台用自己的出向凭证）。",
      "sample": "invalid/invalid-schema-1.1-auth-missing-secret-ref-20001.json"
    }
  ],
  "x-examples": {
    "valid_minimal": "samples/agent-manifest/valid/valid-minimal.json",
    "valid_full": "samples/agent-manifest/valid/valid-full.json",
    "invalid_set": "samples/agent-manifest/invalid/",
    "invalid_platform_rules_set": "samples/agent-manifest/invalid-platform-rules/"
  }
};

// ---------------------------------------------------------------- 类型投影
//
// 以下类型由上面的 JSON Schema 机械转换而来，只表达**结构形状**；
// 取值范围、pattern、条件必填（if/then）等约束一律以 JSON Schema 原件为准。

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestAgent {
  "name": string;
  "display_name": string;
  "type": "llm_agent" | "workflow_agent" | "api_agent" | "rpa_agent" | "human_agent" | "tool_agent";
  "version": string;
  "description": string;
  "vendor"?: string;
  "tags"?: readonly string[];
  "owner_team"?: string;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestProject {
  "project_id": string;
  "environment": string;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestRuntimeAdapterConfig {
  [key: string]: unknown;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestRuntime {
  "protocol": "http" | "https" | "grpc" | "ws" | "mq";
  "contract_mode": "native" | "adapted";
  "adapter"?: string;
  "adapter_config"?: AgentManifestRuntimeAdapterConfig;
  "base_url": string;
  "invoke_path": string;
  "health_path": string;
  "streaming": boolean;
  "async_task": boolean;
  "timeout_ms": number;
  "max_payload_bytes"?: number;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestAuth0 {
  "type": "api_key";
  [key: string]: unknown;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestAuth1 {
  "type": "oauth2";
  [key: string]: unknown;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestAuth2 {
  "type": "mtls";
  [key: string]: unknown;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestAuth3 {
  "type": "none";
  [key: string]: unknown;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestCapabilitiesItemInputSchema {
  "type": "object";
  [key: string]: unknown;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestCapabilitiesItemOutputSchema {
  "type": "object";
  [key: string]: unknown;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestCapabilitiesItem {
  "name": string;
  "description": string;
  "input_schema": AgentManifestCapabilitiesItemInputSchema;
  "output_schema": AgentManifestCapabilitiesItemOutputSchema;
  "supports_stream": boolean;
  "supports_async": boolean;
  "tags"?: readonly string[];
  "dangerous"?: boolean;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestDependenciesItem {
  "agent_name": string;
  "capability": string;
  "optional"?: boolean;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestResourcesCapabilityMaxConcurrency {
  [key: string]: number;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestResources {
  "max_concurrency": number;
  "rate_limit_qps": number;
  "capability_max_concurrency"?: AgentManifestResourcesCapabilityMaxConcurrency;
  "max_payload_bytes"?: number;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestObservability {
  "log_report": boolean;
  "metrics_report": boolean;
  "trace_propagation": boolean;
  "otel_endpoint"?: string;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestHealth {
  "heartbeat_interval_sec": number;
  "offline_timeout_sec": number;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestLifecycle {
  "deprecate_after"?: string;
  "retire_after"?: string;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifestMetadata {
  [key: string]: unknown;
}

/** 由 JSON Schema 机械转换而来 —— 约束真源仍是 `docs/contracts/agent-manifest.schema.json`。 */
export interface AgentManifest {
  "schema_version": "1.0" | "1.1";
  "agent": AgentManifestAgent;
  "project": AgentManifestProject;
  "runtime": AgentManifestRuntime;
  "auth": AgentManifestAuth0 | AgentManifestAuth1 | AgentManifestAuth2 | AgentManifestAuth3;
  "capabilities": readonly AgentManifestCapabilitiesItem[];
  "dependencies"?: readonly AgentManifestDependenciesItem[];
  "resources": AgentManifestResources;
  "observability": AgentManifestObservability;
  "health": AgentManifestHealth;
  "lifecycle"?: AgentManifestLifecycle;
  "metadata"?: AgentManifestMetadata;
}

