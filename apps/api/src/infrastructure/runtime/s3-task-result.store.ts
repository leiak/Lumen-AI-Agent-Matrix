/**
 * 任务结果的**对象存储外置**（C-56）。
 *
 * 契约依据：
 *   - `docs/contracts/stream-async.md` §8（阈值 256KB；超阈值时
 *     `tasks.result` 存 `{"__ref":"s3://..."}`）；
 *   - `docs/conflict-ledger.md` C-56；
 *   - `docs/contracts/error-codes.yaml` `50009 STORAGE_ERROR`
 *     （`details` 只允许 `operation` 与 `bucket`）。
 *
 * ## 为什么自己实现 SigV4
 *
 * 对象存储用的是 AWS 的 **SigV4** 签名（不是平台的出向签名方案 C-111）。
 * 这里手写签名而不是引入 AWS SDK，理由有三：
 *
 *   ① 只需要**一个**动作（PUT 一个对象）——SDK 的绝大部分能力用不上；
 *   ② 签名逻辑**可被断言**（测试里直接比对 `Authorization` 头），
 *      而 SDK 把签名藏在内部，签名错了只能等对象存储报 403；
 *   ③ 少一个依赖，镜像更小、供应链更短。
 *
 * 代价是**必须实现对**：SigV4 的规范串有固定的拼接顺序，
 * 任何一段写错都会变成 403。因此下面的实现严格按 AWS 规范执行，
 * 并在 `test/live/s3-result.live-check.ts` 里对着真实 MinIO 验证过。
 *
 * ## 明文的边界
 *
 * 访问密钥只在 `signRequest` 的栈上存在：算完签名就丢。
 * 它不进日志、不进错误详情、不进审计事件（ES-61 / CF-03）。
 */

import { createHash, createHmac } from "node:crypto";

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { TaskResultStore } from "../../application/runtime/task.repository";

/** 响应体的最小结构（不绑定具体实现）。 */
export interface S3FetchResponseLike {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
}

/** 请求参数的最小结构。 */
export interface S3FetchInitLike {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly signal?: AbortSignal;
}

/** 可注入的 fetch（测试用假实现替换它）。 */
export type S3FetchLike = (url: string, init: S3FetchInitLike) => Promise<S3FetchResponseLike>;

/** 客户端可调参数。 */
export interface S3TaskResultStoreOptions {
  /** 对象存储端点（如 `http://minio:9000`）。 */
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** 路径风格寻址（MinIO 兼容）。 */
  readonly forcePathStyle: boolean;
  /** 上传超时（毫秒）。 */
  readonly uploadTimeoutMs: number;
  /** 时钟（测试可注入；签名时间戳取自它）。 */
  readonly now?: () => Date;
  /** 注入的 fetch；缺省用 Node 内置的全局 `fetch`。 */
  readonly fetchImpl?: S3FetchLike;
}

/** 结果对象在桶内的相对路径。 */
export function buildResultObjectKey(projectId: string, taskId: string): string {
  return `${projectId}/${taskId}/result.json`;
}

/** SHA-256 十六进制摘要。 */
function sha256Hex(data: string): string {
  return createHash("sha256").update(data, "utf8").digest("hex");
}

/** HMAC-SHA256（返回 `Buffer`，供派生链使用）。 */
function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

/** 时间戳格式：`YYYYMMDD'T'HHMMSS'Z'`（UTC）。 */
function amzDate(date: Date): string {
  return date
    .toISOString()
    .replace(/[:-]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

/** 凭证作用域里的日期部分：`YYYYMMDD`。 */
function dateScope(date: Date): string {
  return amzDate(date).slice(0, 8);
}

/**
 * 计算 SigV4 签名。
 *
 * 规范串的顺序是**固定的**（AWS 规范）：
 *
 * ```text
 * CanonicalRequest = METHOD \n CanonicalURI \n CanonicalQueryString \n
 *                    CanonicalHeaders \n SignedHeaders \n HashedPayload
 * StringToSign    = "AWS4-HMAC-SHA256" \n 时间戳 \n 作用域 \n sha256hex(CanonicalRequest)
 * ```
 *
 * `CanonicalHeaders` 的头名必须**小写**并按字典序排序，
 * `SignedHeaders` 是同样顺序的头名用 `;` 连接。
 */
export function signRequest(input: {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly region: string;
  readonly service: string;
  readonly date: Date;
}): Record<string, string> {
  const url = new URL(input.url);
  const timestamp = amzDate(input.date);
  const scope = `${dateScope(input.date)}/${input.region}/${input.service}/aws4_request`;
  const payloadHash = sha256Hex(input.body);

  // 待签名的头：host 必带；`x-amz-*` 由我们自己加。
  const headersToSign: Record<string, string> = {
    host: url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": timestamp,
    ...input.headers,
  };

  const sortedNames = Object.keys(headersToSign)
    .map((name) => name.toLowerCase())
    .sort();
  const canonicalHeaders = sortedNames
    .map((name) => {
      const value =
        headersToSign[name] ?? headersToSign[findOriginalKey(headersToSign, name)] ?? "";
      return `${name}:${value.trim().replace(/\s+/g, " ")}\n`;
    })
    .join("");
  const signedHeaders = sortedNames.join(";");

  const canonicalRequest = [
    input.method,
    canonicalUri(url),
    url.searchParams.toString(),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const stringToSign = ["AWS4-HMAC-SHA256", timestamp, scope, sha256Hex(canonicalRequest)].join(
    "\n",
  );

  const kDate = hmac(`AWS4${input.secretAccessKey}`, dateScope(input.date));
  const kRegion = hmac(kDate, input.region);
  const kService = hmac(kRegion, input.service);
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

  const headers: Record<string, string> = {
    ...input.headers,
    "x-amz-date": timestamp,
    "x-amz-content-sha256": payloadHash,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
  return headers;
}

/** 找出原始大小写的头名（`headersToSign` 的键可能是混合大小写）。 */
function findOriginalKey(headers: Record<string, string>, lowerName: string): string {
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lowerName) {
      return key;
    }
  }
  return lowerName;
}

/**
 * 规范化 URI 路径。
 *
 * S3 的规则**与通用 SigV4 不同**：路径**不重复编码**（已编码的 `%2F` 保持原样）。
 * 我们的对象键只含字母、数字、下划线、连字符、点与 `/`，因此原样使用即可。
 */
function canonicalUri(url: URL): string {
  const path = url.pathname === "" ? "/" : url.pathname;
  return path;
}

/** 任务结果外置到对象存储。 */
export class S3TaskResultStore implements TaskResultStore {
  private readonly fetchImpl: S3FetchLike;
  private readonly now: () => Date;

  constructor(private readonly options: S3TaskResultStoreOptions) {
    this.fetchImpl = options.fetchImpl ?? defaultFetch;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * 写入结果对象。
   *
   * @throws PlatformError `50009 STORAGE_ERROR`——上传失败或对象存储拒绝。
   */
  async put(
    _ctx: RequestContext,
    input: { readonly project_id: string; readonly task_id: string; readonly payload: unknown },
  ): Promise<Record<string, unknown>> {
    const key = buildResultObjectKey(input.project_id, input.task_id);
    const url = buildObjectUrl(this.options, key);
    const body = JSON.stringify(input.payload ?? null);

    const headers = signRequest({
      method: "PUT",
      url,
      headers: { "content-type": "application/json" },
      body,
      accessKeyId: this.options.accessKeyId,
      secretAccessKey: this.options.secretAccessKey,
      region: this.options.region,
      service: "s3",
      date: this.now(),
    });

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.options.uploadTimeoutMs);
    const unref = (timer as unknown as { unref?: () => void }).unref;
    if (typeof unref === "function") {
      unref.call(timer);
    }

    try {
      const response = await this.fetchImpl(url, {
        method: "PUT",
        headers,
        body,
        signal: controller.signal,
      });
      if (response.status < 200 || response.status >= 300) {
        throw storageError("put", this.options.bucket);
      }
    } catch (error) {
      if (error instanceof PlatformError) {
        throw error;
      }
      throw storageError("put", this.options.bucket);
    } finally {
      clearTimeout(timer);
    }

    return { __ref: `s3://${this.options.bucket}/${key}` };
  }
}

/** 拼出对象的目标 URL。 */
export function buildObjectUrl(
  options: Pick<S3TaskResultStoreOptions, "endpoint" | "bucket" | "forcePathStyle">,
  key: string,
): string {
  const endpoint = new URL(options.endpoint);
  if (options.forcePathStyle) {
    const base = endpoint.pathname.endsWith("/")
      ? endpoint.pathname.slice(0, -1)
      : endpoint.pathname;
    return `${endpoint.origin}${base}/${options.bucket}/${key}`;
  }
  // 虚拟主机风格：桶名做子域（`bucket.host`）。
  return `${endpoint.protocol}//${options.bucket}.${endpoint.host}/${key}`;
}

/**
 * 对象存储错误。
 *
 * `details` 只带 `operation` 与 `bucket`（`error-codes.yaml` 的 `detailsFields`）——
 * **不含**响应体、不含密钥、不含端点里的凭据（ES-61 / CF-03）。
 */
function storageError(operation: string, bucket: string): PlatformError {
  return new PlatformError(ERROR_CODES.STORAGE_ERROR, "对象存储读写失败", {
    operation,
    bucket,
  });
}

/** 默认 fetch：Node 内置的全局 `fetch`。 */
const defaultFetch: S3FetchLike = async (url, init) => {
  const response = await fetch(url, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    signal: init.signal,
  });
  return response;
};
