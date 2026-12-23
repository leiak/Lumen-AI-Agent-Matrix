/**
 * 对象存储结果外置（`TaskResultStore`）的测试。
 *
 * 覆盖的契约：
 *   - `docs/contracts/stream-async.md` §8（结果 > 256KB 外置，
 *     `tasks.result` 存 `{"__ref":"s3://..."}`）；
 *   - `docs/conflict-ledger.md` C-56；
 *   - `docs/contracts/error-codes.yaml` `50009 STORAGE_ERROR`
 *     （`details` 只允许 `operation` 与 `bucket`）。
 *
 * ## 为什么签名要单独断言
 *
 * 签名错了不会立刻暴露——MinIO 会返回 `403 SignatureDoesNotMatch`，
 * 而平台侧看到的是"外置失败"。所以这里直接断言签名头的**结构**与
 * **确定性**：同一组输入必须产出同一个签名，body 一变签名必须变。
 *
 * 用例编号：TC-STORAGE-S3-1 ~ TC-STORAGE-S3-6。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import {
  S3TaskResultStore,
  type S3FetchResponseLike,
} from "../../src/infrastructure/runtime/s3-task-result.store";

const CTX: RequestContext = {
  tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  subject: "user-1",
  principal_type: "user",
  roles: [],
  trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  request_id: "req_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
};

const OPTIONS = {
  endpoint: "http://minio:9000",
  region: "us-east-1",
  bucket: "agentvisor-results",
  accessKeyId: "agentvisor",
  secretAccessKey: "agentvisor-local",
  forcePathStyle: true,
  uploadTimeoutMs: 30_000,
  now: () => new Date("2026-12-18T02:03:04.000Z"),
};

/** 记录请求的假 fetch。 */
function fakeFetch(
  respond: (
    url: string,
    init: { headers: Record<string, string>; body?: string },
  ) => S3FetchResponseLike,
): {
  readonly calls: {
    url: string;
    init: { method: string; headers: Record<string, string>; body?: string };
  }[];
  readonly fetchImpl: (
    url: string,
    init: { method: string; headers: Record<string, string>; body?: string },
  ) => Promise<S3FetchResponseLike>;
} {
  const calls: {
    url: string;
    init: { method: string; headers: Record<string, string>; body?: string };
  }[] = [];
  return {
    calls,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return respond(url, init);
    },
  };
}

function okResponse(): S3FetchResponseLike {
  return {
    status: 200,
    headers: { get: () => null },
    text: async () => "",
  };
}

describe("S3 结果外置", () => {
  describe("TC-STORAGE-S3-1 目标地址", () => {
    it("路径风格 → {endpoint}/{bucket}/{project_id}/{task_id}/result.json", async () => {
      const fetcher = fakeFetch(() => okResponse());
      const store = new S3TaskResultStore({ ...OPTIONS, fetchImpl: fetcher.fetchImpl });

      await store.put(CTX, {
        project_id: CTX.project_id,
        task_id: "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
        payload: { ok: true },
      });

      expect(fetcher.calls[0]?.url).toBe(
        `http://minio:9000/agentvisor-results/${CTX.project_id}/tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8/result.json`,
      );
      expect(fetcher.calls[0]?.init.method).toBe("PUT");
    });

    it("虚拟主机风格 → {scheme}://{bucket}.{host}/{key}", async () => {
      const fetcher = fakeFetch(() => okResponse());
      const store = new S3TaskResultStore({
        ...OPTIONS,
        forcePathStyle: false,
        fetchImpl: fetcher.fetchImpl,
      });

      await store.put(CTX, {
        project_id: CTX.project_id,
        task_id: "tsk_1",
        payload: { ok: true },
      });

      expect(fetcher.calls[0]?.url).toBe(
        `http://agentvisor-results.minio:9000/${CTX.project_id}/tsk_1/result.json`,
      );
    });
  });

  describe("TC-STORAGE-S3-2 签名", () => {
    it("带 Authorization / x-amz-date / x-amz-content-sha256", async () => {
      const fetcher = fakeFetch(() => okResponse());
      const store = new S3TaskResultStore({ ...OPTIONS, fetchImpl: fetcher.fetchImpl });

      await store.put(CTX, { project_id: CTX.project_id, task_id: "tsk_1", payload: { ok: true } });

      const headers = fetcher.calls[0]?.init.headers ?? {};
      expect(headers["authorization"]).toMatch(
        /^AWS4-HMAC-SHA256 Credential=agentvisor\/20261218\/us-east-1\/s3\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[0-9a-f]{64}$/,
      );
      expect(headers["x-amz-date"]).toBe("20261218T020304Z");
      expect(headers["x-amz-content-sha256"]).toMatch(/^[0-9a-f]{64}$/);
    });

    it("同一组输入产出同一个签名（确定性）", async () => {
      const first = fakeFetch(() => okResponse());
      const second = fakeFetch(() => okResponse());
      const options = { ...OPTIONS };

      await new S3TaskResultStore({ ...options, fetchImpl: first.fetchImpl }).put(CTX, {
        project_id: CTX.project_id,
        task_id: "tsk_1",
        payload: { ok: true },
      });
      await new S3TaskResultStore({ ...options, fetchImpl: second.fetchImpl }).put(CTX, {
        project_id: CTX.project_id,
        task_id: "tsk_1",
        payload: { ok: true },
      });

      expect(first.calls[0]?.init.headers["authorization"]).toBe(
        second.calls[0]?.init.headers["authorization"],
      );
    });

    it("body 变了签名必须变", async () => {
      const fetcher = fakeFetch(() => okResponse());
      const store = new S3TaskResultStore({ ...OPTIONS, fetchImpl: fetcher.fetchImpl });

      await store.put(CTX, { project_id: CTX.project_id, task_id: "tsk_1", payload: { ok: true } });
      await store.put(CTX, {
        project_id: CTX.project_id,
        task_id: "tsk_1",
        payload: { ok: false },
      });

      expect(fetcher.calls[0]?.init.headers["authorization"]).not.toBe(
        fetcher.calls[1]?.init.headers["authorization"],
      );
    });
  });

  describe("TC-STORAGE-S3-3 返回引用", () => {
    it("返回 {__ref: 's3://{bucket}/{project_id}/{task_id}/result.json'}", async () => {
      const fetcher = fakeFetch(() => okResponse());
      const store = new S3TaskResultStore({ ...OPTIONS, fetchImpl: fetcher.fetchImpl });

      const ref = await store.put(CTX, {
        project_id: CTX.project_id,
        task_id: "tsk_1",
        payload: { ok: true },
      });

      expect(ref).toEqual({
        __ref: `s3://agentvisor-results/${CTX.project_id}/tsk_1/result.json`,
      });
    });
  });

  describe("TC-STORAGE-S3-4 失败映射", () => {
    it("非 2xx → 50009 STORAGE_ERROR，details 只有 operation 与 bucket", async () => {
      const fetcher = fakeFetch(() => ({
        status: 403,
        headers: { get: () => null },
        text: async () => "SignatureDoesNotMatch",
      }));
      const store = new S3TaskResultStore({ ...OPTIONS, fetchImpl: fetcher.fetchImpl });

      const error = await store
        .put(CTX, { project_id: CTX.project_id, task_id: "tsk_1", payload: { ok: true } })
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );

      expect(error).toBeInstanceOf(PlatformError);
      const platformError = error as PlatformError;
      expect(platformError.code).toBe(ERROR_CODES.STORAGE_ERROR);
      const details = platformError.details ?? {};
      expect(details["operation"]).toBe("put");
      expect(details["bucket"]).toBe("agentvisor-results");
      // 密钥与原始响应体都不许进错误详情（ES-61 / CF-03）。
      expect(JSON.stringify(platformError)).not.toContain("agentvisor-local");
      expect(JSON.stringify(platformError)).not.toContain("SignatureDoesNotMatch");
    });

    it("传输层异常 → 50009 STORAGE_ERROR", async () => {
      const store = new S3TaskResultStore({
        ...OPTIONS,
        fetchImpl: async () => {
          throw new Error("connect ECONNREFUSED 10.0.0.1:9000");
        },
      });

      await expect(
        store.put(CTX, { project_id: CTX.project_id, task_id: "tsk_1", payload: { ok: true } }),
      ).rejects.toMatchObject({ code: ERROR_CODES.STORAGE_ERROR });
    });
  });
});
