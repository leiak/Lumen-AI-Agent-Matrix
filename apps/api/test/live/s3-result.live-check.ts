/**
 * 对象存储结果外置的**真实 MinIO 联调**。
 *
 * ## 为什么需要它
 *
 * SigV4 签名**错了不会立刻暴露**：单测能断言签名的**结构**与**确定性**，
 * 但断言不了"这个签名能不能被对象存储接受"。手写签名一旦有一处拼接顺序不对，
 * 表现是 MinIO 返回 `403 SignatureDoesNotMatch`——而平台侧看到的是
 * "外置失败"，排查方向会完全跑偏（去查网络、查桶权限，而不是查签名）。
 *
 * 这个脚本对着**真实 MinIO**（本机 compose 的 `minio` 服务）跑一遍：
 *
 *   1. 确保桶存在（不存在就建）；
 *   2. 用平台的 `S3TaskResultStore` 写入一个结果对象；
 *   3. 用**同一套签名**读回来，断言内容逐字节相同；
 *   4. 断言返回的引用形如 `s3://{bucket}/{project_id}/{task_id}/result.json`。
 *
 * ## 跑什么
 *
 * ```bash
 * pnpm exec tsx apps/api/test/live/s3-result.live-check.ts
 * ```
 *
 * 需要本机 compose 的 `minio` 服务可用。**宿主机**端口见
 * `deploy/compose/.env` 的 `MINIO_PORT`（本机为 `19000`）；容器网络内
 * 才用 `http://minio:9000`。
 * 环境变量可覆盖：`S3_ENDPOINT` / `S3_BUCKET` / `S3_ACCESS_KEY_ID` /
 * `S3_SECRET_ACCESS_KEY`。
 *
 * ## 用例编号
 *
 * `TC-STORAGE-LIVE-1` ~ `TC-STORAGE-LIVE-4`。
 */

import {
  S3TaskResultStore,
  signRequest,
  type S3FetchResponseLike,
} from "../../src/infrastructure/runtime/s3-task-result.store";
import type { RequestContext } from "@agentvisor/tenancy";

const ENDPOINT = process.env["S3_ENDPOINT"] ?? "http://localhost:19000";
const REGION = process.env["S3_REGION"] ?? "us-east-1";
const BUCKET = process.env["S3_BUCKET"] ?? "agentvisor-results";
const ACCESS_KEY_ID = process.env["S3_ACCESS_KEY_ID"] ?? "agentvisor";
const SECRET_ACCESS_KEY = process.env["S3_SECRET_ACCESS_KEY"] ?? "agentvisor-local";

const CTX: RequestContext = {
  tenant_id: "tnt_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  project_id: "prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  subject: "live-check",
  principal_type: "internal",
  roles: [],
  trace_id: "tr_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
  request_id: "req_01HZY7K9Q2M4N6P8R0T2V4X6Y8",
};

let failures = 0;

/** 断言并打印。 */
function check(id: string, ok: boolean, detail: string): void {
  if (ok) {
    process.stdout.write(`  [PASS] ${id} ${detail}\n`);
    return;
  }
  failures += 1;
  process.stdout.write(`  [FAIL] ${id} ${detail}\n`);
}

/** 发一个带签名的请求。 */
async function signedRequest(
  method: string,
  url: string,
  body: string,
  extraHeaders: Record<string, string>,
): Promise<S3FetchResponseLike> {
  const headers = signRequest({
    method,
    url,
    headers: extraHeaders,
    body,
    accessKeyId: ACCESS_KEY_ID,
    secretAccessKey: SECRET_ACCESS_KEY,
    region: REGION,
    service: "s3",
    date: new Date(),
  });
  const response = await fetch(url, { method, headers, body: body === "" ? undefined : body });
  // `Response` 的结构与 `S3FetchResponseLike` 兼容（status / headers.get / text），
  // 直接返回即可——不需要断言。
  return response;
}

async function main(): Promise<void> {
  process.stdout.write(`对象存储联调：${ENDPOINT}（桶 ${BUCKET}）\n`);

  // ---- TC-STORAGE-LIVE-1 桶可写（不存在就建）--------------------------
  const bucketUrl = `${ENDPOINT}/${BUCKET}`;
  const create = await signedRequest("PUT", bucketUrl, "", {});
  const bucketReady = create.status === 200 || create.status === 409;
  check(
    "TC-STORAGE-LIVE-1",
    bucketReady,
    `桶就绪（HTTP ${create.status}；409 = 已存在且归自己所有）`,
  );
  if (!bucketReady) {
    process.stdout.write(`  桶创建失败：${await create.text()}\n`);
    process.exit(1);
  }

  // ---- TC-STORAGE-LIVE-2 写入结果对象 ----------------------------------
  const store = new S3TaskResultStore({
    endpoint: ENDPOINT,
    region: REGION,
    bucket: BUCKET,
    accessKeyId: ACCESS_KEY_ID,
    secretAccessKey: SECRET_ACCESS_KEY,
    forcePathStyle: true,
    uploadTimeoutMs: 30_000,
  });

  const taskId = "tsk_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
  const payload = { summary: "活体联调写入的结果", nested: { ok: true, items: [1, 2, 3] } };
  const ref = await store.put(CTX, {
    project_id: CTX.project_id,
    task_id: taskId,
    payload,
  });
  const expected = `s3://${BUCKET}/${CTX.project_id}/${taskId}/result.json`;
  check("TC-STORAGE-LIVE-2", ref["__ref"] === expected, `引用格式正确（${String(ref["__ref"])}）`);

  // ---- TC-STORAGE-LIVE-3 读回内容逐字节相同 ----------------------------
  const objectUrl = `${ENDPOINT}/${BUCKET}/${CTX.project_id}/${taskId}/result.json`;
  const read = await signedRequest("GET", objectUrl, "", {});
  const text = await read.text();
  const same = read.status === 200 && text === JSON.stringify(payload);
  check("TC-STORAGE-LIVE-3", same, `读回内容一致（HTTP ${read.status}，${text.length} 字节）`);
  if (!same) {
    process.stdout.write(`  读回内容：${text}\n`);
  }

  // ---- TC-STORAGE-LIVE-4 签名错误会被对象存储拒绝 ----------------------
  const bad = await fetch(objectUrl, { method: "GET" });
  check(
    "TC-STORAGE-LIVE-4",
    bad.status === 403,
    `未签名访问被拒绝（HTTP ${bad.status}）——说明签名确实在起作用`,
  );

  if (failures > 0) {
    process.stdout.write(`\n失败 ${failures} 项\n`);
    process.exit(1);
  }
  process.stdout.write("\n全部通过\n");
}

main().catch((error: unknown) => {
  process.stderr.write(`联调脚本异常：${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
