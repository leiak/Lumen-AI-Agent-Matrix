/*
 * --------------------------------------------------------------------------
 * 本文件由代码生成器自动生成 —— **禁止手工编辑**（ES-03）。
 * 生成器：tools/codegen/error-codes.ts（Java）
 * 真源：  docs/contracts/error-codes.yaml
 * 真源版本：1.5.0（更新于 2026-12-24）
 * --------------------------------------------------------------------------
 */
package io.agentvisor.sdk.generated;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/** AgentVisor 错误码常量表（码值来自唯一真源，禁止手写）。 */
public final class ErrorCode {

    private ErrorCode() {
        // 工具类，禁止实例化
    }

    public static final String ERROR_CODE_TABLE_VERSION = "1.5.0";

    public static final int OK = 0;
    public static final int INVALID_PARAM = 10001;
    public static final int INVALID_JSON = 10002;
    public static final int UNSUPPORTED_CONTENT_TYPE = 10003;
    public static final int NOT_FOUND = 10004;
    public static final int CONFLICT = 10005;
    public static final int RATE_LIMITED = 10006;
    public static final int PAYLOAD_TOO_LARGE = 10007;
    public static final int RETIRED_INVALID_CURSOR = 10008;
    public static final int RESERVED = 10009;
    public static final int IDEMPOTENCY_KEY_CONFLICT = 10010;
    public static final int MANIFEST_INVALID = 20001;
    public static final int AGENT_VERSION_EXISTS = 20002;
    public static final int CREDENTIAL_INVALID = 20003;
    public static final int CREDENTIAL_EXPIRED = 20004;
    public static final int AGENT_NAME_CONFLICT = 20005;
    public static final int CAPABILITY_DUPLICATE = 20006;
    public static final int SCHEMA_INVALID = 20007;
    public static final int HEALTH_CHECK_FAILED = 20008;
    public static final int ENV_NOT_ALLOWED = 20009;
    public static final int VERSION_RETIRED = 20010;
    public static final int DEPLOYMENT_NOT_FOUND = 20011;
    public static final int DEPLOYMENT_STATE_INVALID = 20012;
    public static final int AGENT_NOT_FOUND = 20013;
    public static final int AGENT_DISABLED = 20014;
    public static final int CONTRACT_MODE_UNSUPPORTED = 20015;
    public static final int MANIFEST_VERSION_UNSUPPORTED = 20016;
    public static final int DEPENDENCY_INVALID = 20017;
    public static final int VERSION_STATE_INVALID = 20018;
    public static final int AGENT_OFFLINE = 30001;
    public static final int AGENT_TIMEOUT = 30002;
    public static final int CAPABILITY_UNSUPPORTED = 30003;
    public static final int ADAPTER_ERROR = 30004;
    public static final int AGENT_BAD_RESPONSE = 30005;
    public static final int AGENT_OVERLOADED = 30006;
    public static final int STREAM_UNSUPPORTED = 30007;
    public static final int ASYNC_UNSUPPORTED = 30008;
    public static final int TASK_TIMEOUT = 30009;
    public static final int TASK_FAILED = 30010;
    public static final int TASK_CANCELED = 30011;
    public static final int TASK_NOT_FOUND = 30012;
    public static final int OUTPUT_SCHEMA_VIOLATION = 30013;
    public static final int CAPABILITY_NOT_FOUND = 30014;
    public static final int STREAM_PROTOCOL_VIOLATION = 30015;
    public static final int DANGEROUS_CAPABILITY_FORBIDDEN = 30016;
    public static final int ORCHESTRATION_NODE_TIMEOUT = 30017;
    public static final int PROJECT_FORBIDDEN = 40001;
    public static final int UNAUTHENTICATED = 40002;
    public static final int TENANT_FORBIDDEN = 40003;
    public static final int ROLE_FORBIDDEN = 40004;
    public static final int ENV_FORBIDDEN = 40005;
    public static final int TOKEN_EXPIRED = 40006;
    public static final int QUOTA_EXCEEDED = 40007;
    public static final int AGENT_KEY_INVALID = 40008;
    public static final int AGENT_KEY_MISMATCH = 40009;
    public static final int SIGNATURE_INVALID = 40010;
    public static final int SIGNATURE_EXPIRED = 40011;
    public static final int INTERNAL_ERROR = 50001;
    public static final int DEPENDENCY_UNAVAILABLE = 50002;
    public static final int DEPENDENCY_TIMEOUT = 50003;
    public static final int DB_ERROR = 50004;
    public static final int MQ_UNAVAILABLE = 50005;
    public static final int SERIALIZATION_ERROR = 50006;
    public static final int SECRET_UNAVAILABLE = 50007;
    public static final int TEMPORAL_UNAVAILABLE = 50008;
    public static final int STORAGE_ERROR = 50009;

    /** 码值 → HTTP 状态码。`code → HTTP` 是函数（每个码唯一确定一个状态），同一状态可承载多个码（ADR-0008）。 */
    public static final Map<Integer, Integer> HTTP_STATUS_BY_CODE;

    static {
        Map<Integer, Integer> map = new LinkedHashMap<>();
        map.put(0, 200);
        map.put(10001, 400);
        map.put(10002, 400);
        map.put(10003, 415);
        map.put(10004, 404);
        map.put(10005, 409);
        map.put(10006, 429);
        map.put(10007, 413);
        map.put(10008, 409);
        map.put(10009, 400);
        map.put(10010, 409);
        map.put(20001, 400);
        map.put(20002, 409);
        map.put(20003, 401);
        map.put(20004, 410);
        map.put(20005, 409);
        map.put(20006, 400);
        map.put(20007, 400);
        map.put(20008, 503);
        map.put(20009, 409);
        map.put(20010, 409);
        map.put(20011, 404);
        map.put(20012, 409);
        map.put(20013, 404);
        map.put(20014, 403);
        map.put(20015, 400);
        map.put(20016, 400);
        map.put(20017, 400);
        map.put(20018, 409);
        map.put(30001, 503);
        map.put(30002, 504);
        map.put(30003, 400);
        map.put(30004, 502);
        map.put(30005, 502);
        map.put(30006, 503);
        map.put(30007, 400);
        map.put(30008, 400);
        map.put(30009, 504);
        map.put(30010, 500);
        map.put(30011, 409);
        map.put(30012, 404);
        map.put(30013, 502);
        map.put(30014, 404);
        map.put(30015, 502);
        map.put(30016, 403);
        map.put(30017, 504);
        map.put(40001, 403);
        map.put(40002, 401);
        map.put(40003, 403);
        map.put(40004, 403);
        map.put(40005, 403);
        map.put(40006, 401);
        map.put(40007, 429);
        map.put(40008, 401);
        map.put(40009, 403);
        map.put(40010, 401);
        map.put(40011, 401);
        map.put(50001, 500);
        map.put(50002, 503);
        map.put(50003, 504);
        map.put(50004, 500);
        map.put(50005, 503);
        map.put(50006, 500);
        map.put(50007, 503);
        map.put(50008, 503);
        map.put(50009, 500);
        HTTP_STATUS_BY_CODE = Collections.unmodifiableMap(map);
    }

    public static Integer httpStatusFor(int code) {
        return HTTP_STATUS_BY_CODE.get(code);
    }
}
