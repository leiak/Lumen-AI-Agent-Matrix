/**
 * `worker-cleanup` 进程侧驱动器的用例（`TC-RET-RUN-*`）。
 *
 * 契约依据：`docs/security/data-retention-and-masking.md` §4.1 / §6、
 * `docs/engineering/deployment-topology.md`（CronJob 的失败语义）。
 */

import type {
  RetentionCleanupSummary,
  RunRetentionCleanupUseCase,
} from "@agentvisor/retention/application";

import {
  RetentionCleanupRunner,
  retentionExitCode,
  type RetentionRunnerLogger,
} from "../src/retention-cleanup.runner";

/** 造一个只记录调用的假用例。 */
function fakeUseCase(summary: RetentionCleanupSummary | Error): {
  useCase: RunRetentionCleanupUseCase;
  calls: () => number;
} {
  let calls = 0;
  const useCase = {
    run: jest.fn(async (): Promise<RetentionCleanupSummary> => {
      calls += 1;
      if (summary instanceof Error) {
        throw summary;
      }
      return summary;
    }),
  } as unknown as RunRetentionCleanupUseCase;
  return { useCase, calls: () => calls };
}

/** 造一个记录日志的假 logger。 */
function fakeLogger(): RetentionRunnerLogger & {
  infos: Record<string, unknown>[];
  warns: Record<string, unknown>[];
} {
  const infos: Record<string, unknown>[] = [];
  const warns: Record<string, unknown>[] = [];
  return {
    infos,
    warns,
    info: (payload: Record<string, unknown>): void => {
      infos.push(payload);
    },
    warn: (payload: Record<string, unknown>): void => {
      warns.push(payload);
    },
  };
}

const SUMMARY: RetentionCleanupSummary = {
  tenants: 2,
  deleted: 7,
  tables: [{ table: "call_records", deleted: 7 }],
  failures: [],
};

describe("保留期清理运行器", () => {
  it("TC-RET-RUN-1 跑一轮并把汇总写进日志", async () => {
    const logger = fakeLogger();
    const { useCase } = fakeUseCase(SUMMARY);
    const runner = new RetentionCleanupRunner(useCase, logger);

    const result = await runner.run();

    expect(result.deleted).toBe(7);
    expect(logger.infos).toHaveLength(1);
    expect(logger.infos[0]).toMatchObject({ tenants: 2, deleted: 7, failures: 0 });
  });

  it("TC-RET-RUN-2 每个失败项各写一条告警", async () => {
    const logger = fakeLogger();
    const { useCase } = fakeUseCase({
      ...SUMMARY,
      failures: [
        { tenant_id: "t1", table: "tasks", message: "boom" },
        { tenant_id: "t2", table: "audit_events", message: "bang" },
      ],
    });
    const runner = new RetentionCleanupRunner(useCase, logger);

    await runner.run();

    expect(logger.warns).toHaveLength(2);
    expect(logger.warns[0]).toMatchObject({ tenant_id: "t1", table: "tasks" });
    expect(logger.warns[1]).toMatchObject({ tenant_id: "t2", table: "audit_events" });
  });

  it("TC-RET-RUN-3 用例抛出的异常不被吞掉", async () => {
    const logger = fakeLogger();
    const { useCase } = fakeUseCase(new Error("保留期策略读不出来"));
    const runner = new RetentionCleanupRunner(useCase, logger);

    await expect(runner.run()).rejects.toThrow("保留期策略读不出来");
    expect(logger.infos).toHaveLength(0);
  });

  it("TC-RET-RUN-4 全成功时退出码为 0", () => {
    expect(retentionExitCode(SUMMARY)).toBe(0);
  });

  it("TC-RET-RUN-5 有失败项时退出码为 1", () => {
    expect(
      retentionExitCode({
        ...SUMMARY,
        failures: [{ tenant_id: "t1", table: "tasks", message: "boom" }],
      }),
    ).toBe(1);
  });
});
