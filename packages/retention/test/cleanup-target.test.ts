/**
 * 清理目标的领域用例（`TC-RET-TGT-*`）。
 *
 * 契约依据：`docs/security/data-retention-and-masking.md` §2（D1 ~ D14）、
 * §4.2（各表的清理语句形态）、DM-04。
 */

import {
  CLEANUP_TARGETS,
  OFFLINE_INSTANCE_GRACE_DAYS,
  REVOKED_CREDENTIAL_GRACE_DAYS,
  findCleanupTarget,
  resolveCutoff,
} from "../src/domain/cleanup-target";
import { parseRetentionPolicy } from "../src/domain/retention-policy";
import { SAMPLE_POLICY } from "./support/fakes";

describe("清理目标", () => {
  it("TC-RET-TGT-1 清理目标恰好八张表", () => {
    expect(CLEANUP_TARGETS.map((target) => target.id)).toEqual([
      "call_records",
      "audit_events",
      "tasks",
      "event_outbox",
      "agent_health_evidence",
      "agent_config_items",
      "agent_credentials_inbound",
      "agent_credentials_outbound",
    ]);
  });

  it("TC-RET-TGT-2 前四张表按 retention.default 的键过期", () => {
    expect(findCleanupTarget("call_records").retention_key).toBe("call_records_days");
    expect(findCleanupTarget("audit_events").retention_key).toBe("audit_events_days");
    expect(findCleanupTarget("tasks").retention_key).toBe("tasks_days");
    expect(findCleanupTarget("event_outbox").retention_key).toBe("events_days");
  });

  it("TC-RET-TGT-3 后四张表没有独立保留期键（DM-04）", () => {
    for (const id of [
      "agent_health_evidence",
      "agent_config_items",
      "agent_credentials_inbound",
      "agent_credentials_outbound",
    ] as const) {
      expect(findCleanupTarget(id).retention_key).toBeNull();
    }
  });

  it("TC-RET-TGT-4 已吊销凭证的宽限期是 30 天", () => {
    expect(REVOKED_CREDENTIAL_GRACE_DAYS).toBe(30);
    expect(findCleanupTarget("agent_credentials_inbound").grace_days).toBe(30);
    expect(findCleanupTarget("agent_credentials_outbound").grace_days).toBe(30);
  });

  it("TC-RET-TGT-5 已下线实例的健康证据宽限期是 30 天", () => {
    expect(OFFLINE_INSTANCE_GRACE_DAYS).toBe(30);
    expect(findCleanupTarget("agent_health_evidence").grace_days).toBe(30);
  });

  it("TC-RET-TGT-6 配置项孤儿行按存在性谓词过期，没有时间截止线", () => {
    const target = findCleanupTarget("agent_config_items");
    expect(target.expiry).toBe("orphan");
    expect(() => resolveCutoff(target, SAMPLE_POLICY, new Date())).toThrow(/没有时间截止线/);
  });

  it("TC-RET-TGT-7 按保留期键算出的截止时刻正确", () => {
    const now = new Date("2026-12-24T00:00:00.000Z");
    const policy = parseRetentionPolicy(SAMPLE_POLICY);
    expect(resolveCutoff(findCleanupTarget("call_records"), policy, now).toISOString()).toBe(
      "2026-11-24T00:00:00.000Z",
    );
    expect(resolveCutoff(findCleanupTarget("tasks"), policy, now).toISOString()).toBe(
      "2026-12-17T00:00:00.000Z",
    );
  });

  it("TC-RET-TGT-8 无独立键的目标按宽限期算截止时刻", () => {
    const now = new Date("2026-12-24T00:00:00.000Z");
    expect(
      resolveCutoff(
        findCleanupTarget("agent_credentials_inbound"),
        SAMPLE_POLICY,
        now,
      ).toISOString(),
    ).toBe("2026-11-24T00:00:00.000Z");
  });

  it("TC-RET-TGT-9 未知的目标标识被拒绝", () => {
    expect(() => findCleanupTarget("nope" as never)).toThrow(/未知的清理目标/);
  });
});
