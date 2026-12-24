/**
 * 「提交执行」用例（`RunOrchestrationUseCase`）的**装配夹具**。
 *
 * ## 为什么单独一个文件
 *
 * `orchestration-run.usecase.test.ts` 光是"造一个用例 + 它的五个假实现"就占了
 * 五十来行——放在测试文件里会让它**超过 500 行**（ES-06）。
 * 把装配逻辑沉到这里，测试文件只留**断言**。
 *
 * ## 纪律
 *
 * 这里只做**装配**：把假实现拼成用例、把参数补成合法的幂等记录。
 * "该不该失败"一律由测试文件的断言回答。
 */

import { RunOrchestrationUseCase } from "../../src/application/orchestration/orchestration-run.usecase";
import { computeRequestHash } from "../../src/domain/runtime/idempotency";
import type { IdempotencyRecord } from "../../src/application/registration/idempotency.store";
import { FakeAuditSink } from "./fakes";
import {
  FakeCapabilitySource,
  FakeEngine,
  FakeOrchestrationStore,
  orchestrationEntry,
  StubIdempotencyStore,
} from "./group-d-fakes";

/** 编排 id（`orc_` + 26 位 ULID）。 */
export const ORC_ID = orchestrationEntry().id;

/** 幂等键（长度在 AI-07 的 128 字符上限内）。 */
export const IDEMPOTENCY_KEY = "run-key-1";

/**
 * 造一条幂等记录。
 *
 * 缺省的 `request_hash` 与"编排 id + 空 inputs"的摘要一致——这样"命中"用例
 * 只需要关心**响应数据**，不必每次都重新算一遍摘要。
 */
export function idempotencyRecord(overrides: Partial<IdempotencyRecord> = {}): IdempotencyRecord {
  return {
    idempotency_key: IDEMPOTENCY_KEY,
    request_hash: computeRequestHash({ orchestration_id: ORC_ID, inputs: {} }),
    response_status: 202,
    response_data: {
      workflow_id: "demo__1.0.0__exec_first",
      run_id: "run_first",
      execution_id: "exec_first",
    },
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    ...overrides,
  };
}

/**
 * 造一个"提交执行"用例及其全部假实现。
 *
 * @param options.status 编排状态（缺省 `active`）——用来过状态闸门或撞它。
 * @param options.ttlSeconds 幂等窗口；不给就**不传** options，让构造参数走默认值。
 */
export function buildRunUseCase(
  options: {
    readonly status?: "draft" | "active" | "disabled" | "archived";
    readonly ttlSeconds?: number;
  } = {},
): {
  readonly useCase: RunOrchestrationUseCase;
  readonly store: FakeOrchestrationStore;
  readonly capabilities: FakeCapabilitySource;
  readonly engine: FakeEngine;
  readonly idempotency: StubIdempotencyStore;
  readonly audit: FakeAuditSink;
} {
  const store = new FakeOrchestrationStore();
  store.entry = orchestrationEntry({ status: options.status ?? "active" });
  const capabilities = new FakeCapabilitySource();
  const engine = new FakeEngine();
  const idempotency = new StubIdempotencyStore();
  const audit = new FakeAuditSink();
  // 没给 TTL 时**故意不传** options —— 让构造参数走它自己的默认值（`{}`），
  // 这条默认值分支（幂等窗口缺省 24 小时）也是要覆盖的行为之一。
  const useCase =
    options.ttlSeconds === undefined
      ? new RunOrchestrationUseCase(store, capabilities, engine, idempotency, audit)
      : new RunOrchestrationUseCase(store, capabilities, engine, idempotency, audit, {
          idempotencyTtlSeconds: options.ttlSeconds,
        });
  return { useCase, store, capabilities, engine, idempotency, audit };
}
