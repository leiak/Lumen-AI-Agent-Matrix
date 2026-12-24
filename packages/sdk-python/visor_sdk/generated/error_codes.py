# --------------------------------------------------------------------------
# 本文件由代码生成器自动生成 —— **禁止手工编辑**（ES-03）。
# 生成器：tools/codegen/error-codes.ts（Python）
# 真源：  docs/contracts/error-codes.yaml
# 真源版本：1.5.0（更新于 2026-12-24）
# --------------------------------------------------------------------------

from __future__ import annotations

from enum import IntEnum
from typing import Dict, Final, Optional, Tuple

ERROR_CODE_TABLE_VERSION: Final[str] = "1.5.0"


class ErrorCode(IntEnum):
    """AgentVisor 错误码常量表（码值来自唯一真源，禁止手写）。"""

    OK = 0
    INVALID_PARAM = 10001
    INVALID_JSON = 10002
    UNSUPPORTED_CONTENT_TYPE = 10003
    NOT_FOUND = 10004
    CONFLICT = 10005
    RATE_LIMITED = 10006
    PAYLOAD_TOO_LARGE = 10007
    RETIRED_INVALID_CURSOR = 10008
    RESERVED = 10009
    IDEMPOTENCY_KEY_CONFLICT = 10010
    MANIFEST_INVALID = 20001
    AGENT_VERSION_EXISTS = 20002
    CREDENTIAL_INVALID = 20003
    CREDENTIAL_EXPIRED = 20004
    AGENT_NAME_CONFLICT = 20005
    CAPABILITY_DUPLICATE = 20006
    SCHEMA_INVALID = 20007
    HEALTH_CHECK_FAILED = 20008
    ENV_NOT_ALLOWED = 20009
    VERSION_RETIRED = 20010
    DEPLOYMENT_NOT_FOUND = 20011
    DEPLOYMENT_STATE_INVALID = 20012
    AGENT_NOT_FOUND = 20013
    AGENT_DISABLED = 20014
    CONTRACT_MODE_UNSUPPORTED = 20015
    MANIFEST_VERSION_UNSUPPORTED = 20016
    DEPENDENCY_INVALID = 20017
    VERSION_STATE_INVALID = 20018
    AGENT_OFFLINE = 30001
    AGENT_TIMEOUT = 30002
    CAPABILITY_UNSUPPORTED = 30003
    ADAPTER_ERROR = 30004
    AGENT_BAD_RESPONSE = 30005
    AGENT_OVERLOADED = 30006
    STREAM_UNSUPPORTED = 30007
    ASYNC_UNSUPPORTED = 30008
    TASK_TIMEOUT = 30009
    TASK_FAILED = 30010
    TASK_CANCELED = 30011
    TASK_NOT_FOUND = 30012
    OUTPUT_SCHEMA_VIOLATION = 30013
    CAPABILITY_NOT_FOUND = 30014
    STREAM_PROTOCOL_VIOLATION = 30015
    DANGEROUS_CAPABILITY_FORBIDDEN = 30016
    ORCHESTRATION_NODE_TIMEOUT = 30017
    PROJECT_FORBIDDEN = 40001
    UNAUTHENTICATED = 40002
    TENANT_FORBIDDEN = 40003
    ROLE_FORBIDDEN = 40004
    ENV_FORBIDDEN = 40005
    TOKEN_EXPIRED = 40006
    QUOTA_EXCEEDED = 40007
    AGENT_KEY_INVALID = 40008
    AGENT_KEY_MISMATCH = 40009
    SIGNATURE_INVALID = 40010
    SIGNATURE_EXPIRED = 40011
    INTERNAL_ERROR = 50001
    DEPENDENCY_UNAVAILABLE = 50002
    DEPENDENCY_TIMEOUT = 50003
    DB_ERROR = 50004
    MQ_UNAVAILABLE = 50005
    SERIALIZATION_ERROR = 50006
    SECRET_UNAVAILABLE = 50007
    TEMPORAL_UNAVAILABLE = 50008
    STORAGE_ERROR = 50009


#: 码值 → (HTTP 状态码, 英文名, 中文名, 分区, 可重试, 致命)
ERROR_CODE_META: Final[Dict[int, Tuple[int, str, str, str, bool, bool]]] = {
    0: (200, "success", "成功", "success", false, false),
    10001: (400, "invalid parameter", "参数校验失败", "common", false, false),
    10002: (400, "invalid json body", "JSON 解析失败", "common", false, false),
    10003: (415, "unsupported content type", "不支持的内容类型", "common", false, false),
    10004: (404, "resource not found", "资源不存在", "common", false, false),
    10005: (409, "resource conflict", "资源冲突", "common", false, false),
    10006: (429, "rate limited", "触发速率限制", "common", true, false),
    10007: (413, "payload too large", "请求体过大", "common", false, false),
    10008: (409, "retired: invalid cursor", "（已作废）游标分页非法", "common", false, false),
    10009: (400, "reserved", "（预留）", "common", false, false),
    10010: (409, "idempotency key conflict", "幂等键冲突", "common", false, false),
    20001: (400, "manifest validation failed", "Manifest 校验失败", "registration", false, false),
    20002: (409, "agent version already exists", "智能体版本已存在", "registration", false, false),
    20003: (401, "credential invalid", "凭证无效", "registration", false, false),
    20004: (410, "credential expired", "凭证已过期", "registration", false, false),
    20005: (409, "agent name conflict", "智能体名称冲突", "registration", false, false),
    20006: (400, "duplicate capability name", "能力名重复", "registration", false, false),
    20007: (400, "invalid input/output schema", "输入输出 Schema 非法", "registration", false, false),
    20008: (503, "health check failed", "健康检查失败", "registration", true, false),
    20009: (409, "environment not allowed", "环境不允许", "registration", false, false),
    20010: (409, "version retired", "版本已下线", "registration", false, true),
    20011: (404, "deployment not found", "部署不存在", "registration", false, false),
    20012: (409, "deployment state invalid", "部署状态非法", "registration", false, false),
    20013: (404, "agent not found", "智能体不存在", "registration", false, false),
    20014: (403, "agent disabled", "智能体已禁用", "registration", false, true),
    20015: (400, "unsupported contract mode", "接入模式不支持", "registration", false, false),
    20016: (400, "unsupported manifest schema version", "Manifest 版本不支持", "registration", false, false),
    20017: (400, "invalid dependency declaration", "依赖声明非法", "registration", false, false),
    20018: (409, "version state invalid", "版本状态非法", "registration", false, false),
    30001: (503, "agent offline", "智能体离线", "runtime", true, false),
    30002: (504, "agent invocation timeout", "调用超时", "runtime", true, false),
    30003: (400, "capability unsupported", "能力不支持", "runtime", false, true),
    30004: (502, "adapter error", "适配器错误", "runtime", true, false),
    30005: (502, "malformed agent response", "智能体返回非法", "runtime", true, false),
    30006: (503, "agent overloaded", "智能体并发超限", "runtime", true, false),
    30007: (400, "streaming unsupported", "不支持流式", "runtime", false, true),
    30008: (400, "async unsupported", "不支持异步", "runtime", false, true),
    30009: (504, "task timeout", "任务超时", "runtime", false, true),
    30010: (500, "task failed", "任务失败", "runtime", false, true),
    30011: (409, "task canceled", "任务已取消", "runtime", false, true),
    30012: (404, "task not found", "任务不存在", "runtime", false, false),
    30013: (502, "output schema violation", "输出不符合 Schema", "runtime", false, true),
    30014: (404, "capability not declared", "能力未声明", "runtime", false, true),
    30015: (502, "stream protocol violation", "流式协议违规", "runtime", false, true),
    30016: (403, "dangerous capability forbidden", "危险能力未授权", "runtime", false, true),
    30017: (504, "orchestration node timeout", "编排节点超时", "runtime", false, true),
    40001: (403, "project forbidden", "无项目权限", "security", false, true),
    40002: (401, "unauthenticated", "未认证", "security", false, true),
    40003: (403, "tenant forbidden", "无租户权限", "security", false, true),
    40004: (403, "role forbidden", "角色权限不足", "security", false, true),
    40005: (403, "environment forbidden", "无环境权限", "security", false, true),
    40006: (401, "token expired", "令牌过期", "security", true, true),
    40007: (429, "quota exceeded", "配额超限", "security", false, true),
    40008: (401, "agent key invalid", "Agent Key 无效", "security", false, true),
    40009: (403, "agent key mismatch", "Agent Key 与资源不匹配", "security", false, true),
    40010: (401, "signature invalid", "签名校验失败", "security", false, true),
    40011: (401, "signature expired", "签名超出时间窗", "security", false, true),
    50001: (500, "internal server error", "平台内部错误", "platform", true, true),
    50002: (503, "dependency unavailable", "依赖不可用", "platform", true, true),
    50003: (504, "dependency timeout", "依赖超时", "platform", true, true),
    50004: (500, "database error", "数据库错误", "platform", true, true),
    50005: (503, "message queue unavailable", "消息队列不可用", "platform", true, true),
    50006: (500, "serialization error", "序列化失败", "platform", false, true),
    50007: (503, "secret service unavailable", "密钥服务不可用", "platform", true, true),
    50008: (503, "orchestration engine unavailable", "编排引擎不可用", "platform", true, true),
    50009: (500, "object storage error", "对象存储错误", "platform", true, true),
}


#: 码值 → HTTP 状态码。`code → HTTP` 是函数（每个码唯一确定一个状态），同一状态可承载多个码（ADR-0008）。
HTTP_STATUS_BY_CODE: Final[Dict[int, int]] = {
    0: 200,
    10001: 400,
    10002: 400,
    10003: 415,
    10004: 404,
    10005: 409,
    10006: 429,
    10007: 413,
    10008: 409,
    10009: 400,
    10010: 409,
    20001: 400,
    20002: 409,
    20003: 401,
    20004: 410,
    20005: 409,
    20006: 400,
    20007: 400,
    20008: 503,
    20009: 409,
    20010: 409,
    20011: 404,
    20012: 409,
    20013: 404,
    20014: 403,
    20015: 400,
    20016: 400,
    20017: 400,
    20018: 409,
    30001: 503,
    30002: 504,
    30003: 400,
    30004: 502,
    30005: 502,
    30006: 503,
    30007: 400,
    30008: 400,
    30009: 504,
    30010: 500,
    30011: 409,
    30012: 404,
    30013: 502,
    30014: 404,
    30015: 502,
    30016: 403,
    30017: 504,
    40001: 403,
    40002: 401,
    40003: 403,
    40004: 403,
    40005: 403,
    40006: 401,
    40007: 429,
    40008: 401,
    40009: 403,
    40010: 401,
    40011: 401,
    50001: 500,
    50002: 503,
    50003: 504,
    50004: 500,
    50005: 503,
    50006: 500,
    50007: 503,
    50008: 503,
    50009: 500,
}


ERROR_CATEGORIES: Final[Dict[str, str]] = {
    "success": "成功",
    "common": "通用 / 参数 / 限流",
    "registration": "注册与生命周期",
    "runtime": "调用与运行时",
    "security": "认证 / 授权 / 配额 / 租户边界",
    "platform": "平台内部 / 依赖故障",
}



def http_status_for(code: int) -> Optional[int]:
    """返回码值对应的 HTTP 状态码；未登记的码返回 None。"""
    return HTTP_STATUS_BY_CODE.get(code)
