/**
 * 凭证端点的**统一用例**测试（应用层门面）。
 *
 * 契约依据：
 *   - `docs/contracts/openapi.yaml` 的 `listCredentials` / `createCredential` /
 *     `rotateCredential` / `revokeCredential`；
 *   - `docs/platform/console-views.md` §4（凭证 Tab 需要同时看到入向与出向计数）
 *     与 §5.5（凭证列表端点）；
 *   - `docs/contracts/api-index.md` §8（端点矩阵）。
 *
 * ## 为什么要有这一层
 *
 * 四个凭证端点的路径**不带方向**，但凭证分存两张表（`agent_credentials_inbound` /
 * `agent_credentials_outbound`）。因此端点必须先回答"这条凭证是哪个方向的"，
 * 才能落到对应的生命周期用例上。
 *
 * 这一层（门面）只做两件事：
 *
 *   ① **分派**：按 `direction` 选用例；按凭证目录查到的方向选轮换 / 吊销用例；
 *   ② **合并**：列表跨两个方向合并成一份，并按 `created_at DESC, id DESC` 全局排序。
 *
 * 合并放在**数据层**（`CredentialDirectory` 的一条 UNION 查询）而不是应用层拼两页，
 * 因为应用层拼接在深分页下要拉 `offset + page_size` 行，白白放大数据量。
 *
 * 用例编号：TC-CRED-DIR-APP-1 ~ TC-CRED-DIR-APP-5。
 */

import { ERROR_CODES } from "@agentvisor/protocol";
import type { PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { CredentialDirectory } from "../../src/application/credentials/credential-directory";
import type { CredentialView } from "../../src/application/credentials/credential-view";
import {
  CreateCredentialUseCase,
  ListCredentialsUseCase,
  RevokeCredentialUseCase,
  RotateCredentialUseCase,
} from "../../src/application/credentials/credential.usecase";
import type {
  CreateInboundCredentialCommand,
  CreateInboundCredentialResult,
  RevokeInboundCredentialCommand,
  RevokeInboundCredentialResult,
  RotateInboundCredentialCommand,
  RotateInboundCredentialResult,
} from "../../src/application/credentials/inbound-credential.usecase";
import type {
  CreateOutboundCredentialCommand,
  CreateOutboundCredentialResult,
  RevokeOutboundCredentialCommand,
  RevokeOutboundCredentialResult,
  RotateOutboundCredentialCommand,
  RotateOutboundCredentialResult,
} from "../../src/application/credentials/outbound-credential.usecase";
import { FIXTURE, requestContext } from "../support/fakes";

const NOW = "2026-01-01T00:00:00.000Z";

function view(overrides: Partial<CredentialView> = {}): CredentialView {
  return {
    id: FIXTURE.credential_id,
    agent_id: FIXTURE.agent_id,
    direction: "outbound",
    type: "api_key",
    key_prefix: "sk_test_ab12",
    status: "active",
    expires_at: undefined,
    last_used_at: undefined,
    created_at: NOW,
    ...overrides,
  };
}

/** 凭证目录的假实现（内存版）。 */
class StubCredentialDirectory implements CredentialDirectory {
  readonly items = new Map<string, CredentialView>();
  readonly listCalls: { agent_id: string; page: number; page_size: number }[] = [];

  async findById(
    _ctx: RequestContext,
    agentId: string,
    credentialId: string,
  ): Promise<CredentialView | null> {
    const found = this.items.get(credentialId);
    if (found === undefined || found.agent_id !== agentId) {
      return null;
    }
    return found;
  }

  async listByAgent(
    _ctx: RequestContext,
    agentId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: CredentialView[]; total: number }> {
    this.listCalls.push({ agent_id: agentId, page, page_size: pageSize });
    const all = [...this.items.values()].filter((item) => item.agent_id === agentId);
    const start = (page - 1) * pageSize;
    return { items: all.slice(start, start + pageSize), total: all.length };
  }
}

/** 入向创建用例的假实现。 */
class StubCreateInbound {
  readonly commands: CreateInboundCredentialCommand[] = [];
  result: CreateInboundCredentialResult | Error = {
    credential: {
      id: FIXTURE.credential_id,
      agent_id: FIXTURE.agent_id,
      direction: "inbound",
      type: "api_key",
      key_prefix: "ak_test_ab12",
      status: "active",
      expires_at: undefined,
      last_used_at: undefined,
      created_at: NOW,
    },
    key: "ak_test_ab12_00112233445566778899aabbccddeeff",
  };

  async execute(command: CreateInboundCredentialCommand): Promise<CreateInboundCredentialResult> {
    this.commands.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 出向创建用例的假实现。 */
class StubCreateOutbound {
  readonly commands: CreateOutboundCredentialCommand[] = [];
  result: CreateOutboundCredentialResult | Error = {
    credential: {
      id: FIXTURE.credential_id,
      agent_id: FIXTURE.agent_id,
      direction: "outbound",
      type: "api_key",
      key_prefix: "sk_test_ab12",
      status: "active",
      expires_at: undefined,
      last_used_at: undefined,
      created_at: NOW,
    },
    key: "sk_test_ab12_00112233445566778899aabbccddeeff",
  };

  async execute(command: CreateOutboundCredentialCommand): Promise<CreateOutboundCredentialResult> {
    this.commands.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 入向轮换用例的假实现。 */
class StubRotateInbound {
  readonly commands: RotateInboundCredentialCommand[] = [];
  result: RotateInboundCredentialResult | Error = {
    credential: {
      id: FIXTURE.credential_id,
      agent_id: FIXTURE.agent_id,
      direction: "inbound",
      type: "api_key",
      key_prefix: "ak_test_ab12",
      status: "active",
      expires_at: undefined,
      last_used_at: undefined,
      created_at: NOW,
    },
    key: "ak_test_ab12_00112233445566778899aabbccddeeff",
    grace_until: "2026-01-01T00:01:00.000Z",
  };

  async execute(command: RotateInboundCredentialCommand): Promise<RotateInboundCredentialResult> {
    this.commands.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 出向轮换用例的假实现。 */
class StubRotateOutbound {
  readonly commands: RotateOutboundCredentialCommand[] = [];
  result: RotateOutboundCredentialResult | Error = {
    credential: {
      id: FIXTURE.credential_id,
      agent_id: FIXTURE.agent_id,
      direction: "outbound",
      type: "api_key",
      key_prefix: "sk_test_ab12",
      status: "active",
      expires_at: undefined,
      last_used_at: undefined,
      created_at: NOW,
    },
    key: "sk_test_ab12_00112233445566778899aabbccddeeff",
    grace_until: undefined,
  };

  async execute(command: RotateOutboundCredentialCommand): Promise<RotateOutboundCredentialResult> {
    this.commands.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 入向吊销用例的假实现。 */
class StubRevokeInbound {
  readonly commands: RevokeInboundCredentialCommand[] = [];
  result: RevokeInboundCredentialResult | Error = {
    credential_id: FIXTURE.credential_id,
    status: "revoked",
    changed: true,
  };

  async execute(command: RevokeInboundCredentialCommand): Promise<RevokeInboundCredentialResult> {
    this.commands.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 出向吊销用例的假实现。 */
class StubRevokeOutbound {
  readonly commands: RevokeOutboundCredentialCommand[] = [];
  result: RevokeOutboundCredentialResult | Error = {
    credential_id: FIXTURE.credential_id,
    status: "revoked",
    changed: true,
  };

  async execute(command: RevokeOutboundCredentialCommand): Promise<RevokeOutboundCredentialResult> {
    this.commands.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

describe("凭证统一用例（门面层）", () => {
  const ctx = requestContext();
  let directory: StubCredentialDirectory;
  let createInbound: StubCreateInbound;
  let createOutbound: StubCreateOutbound;
  let rotateInbound: StubRotateInbound;
  let rotateOutbound: StubRotateOutbound;
  let revokeInbound: StubRevokeInbound;
  let revokeOutbound: StubRevokeOutbound;

  beforeEach(() => {
    directory = new StubCredentialDirectory();
    createInbound = new StubCreateInbound();
    createOutbound = new StubCreateOutbound();
    rotateInbound = new StubRotateInbound();
    rotateOutbound = new StubRotateOutbound();
    revokeInbound = new StubRevokeInbound();
    revokeOutbound = new StubRevokeOutbound();
  });

  describe("TC-CRED-DIR-APP-1 统一列表", () => {
    it("跨方向合并成一份，并按 created_at DESC, id DESC 全局排序", async () => {
      directory.items.set("cred_b", view({ id: "cred_b", created_at: "2026-01-02T00:00:00.000Z" }));
      directory.items.set(
        "cred_a",
        view({
          id: "cred_a",
          direction: "inbound",
          created_at: "2026-01-03T00:00:00.000Z",
        }),
      );
      directory.items.set("cred_c", view({ id: "cred_c", created_at: "2026-01-01T00:00:00.000Z" }));
      const list = new ListCredentialsUseCase(directory);

      const result = await list.execute(
        { agent_id: FIXTURE.agent_id, page: 1, page_size: 20 },
        ctx,
      );

      expect(result.items.map((item) => item.id)).toEqual(["cred_a", "cred_b", "cred_c"]);
      expect(result.total).toBe(3);
    });

    it("分页元信息与实际条数一致（C-17）", async () => {
      for (let index = 0; index < 5; index += 1) {
        directory.items.set(`cred_${index}`, view({ id: `cred_${index}` }));
      }
      const list = new ListCredentialsUseCase(directory);

      const result = await list.execute({ agent_id: FIXTURE.agent_id, page: 2, page_size: 2 }, ctx);

      expect(result.page).toBe(2);
      expect(result.page_size).toBe(2);
      expect(result.total).toBe(5);
      expect(result.has_next).toBe(true);
      expect(result.items).toHaveLength(2);
      expect(directory.listCalls[0]).toMatchObject({ page: 2, page_size: 2 });
    });

    it("最后一页 → has_next = false", async () => {
      directory.items.set("cred_a", view({ id: "cred_a" }));
      const list = new ListCredentialsUseCase(directory);

      const result = await list.execute(
        { agent_id: FIXTURE.agent_id, page: 1, page_size: 20 },
        ctx,
      );

      expect(result.has_next).toBe(false);
    });
  });

  describe("TC-CRED-DIR-APP-2 创建按方向分派", () => {
    it("direction=inbound → 走入向用例，出向用例**不被调用**", async () => {
      const create = new CreateCredentialUseCase(createInbound, createOutbound);

      const result = await create.execute(
        { agent_id: FIXTURE.agent_id, direction: "inbound", type: "api_key" },
        ctx,
      );

      expect(createInbound.commands).toHaveLength(1);
      expect(createOutbound.commands).toHaveLength(0);
      expect(result.credential.direction).toBe("inbound");
      expect(result.key).toBe("ak_test_ab12_00112233445566778899aabbccddeeff");
    });

    it("direction=outbound → 走出向用例", async () => {
      const create = new CreateCredentialUseCase(createInbound, createOutbound);

      const result = await create.execute(
        { agent_id: FIXTURE.agent_id, direction: "outbound", type: "api_key" },
        ctx,
      );

      expect(createOutbound.commands).toHaveLength(1);
      expect(createInbound.commands).toHaveLength(0);
      expect(result.credential.direction).toBe("outbound");
    });

    it("direction 非法 → 10001，details.field = direction，两个用例都不调用", async () => {
      const create = new CreateCredentialUseCase(createInbound, createOutbound);

      const error = (await create
        .execute({ agent_id: FIXTURE.agent_id, direction: "sideways", type: "api_key" }, ctx)
        .then(() => undefined)
        .catch((err: unknown) => err as PlatformError)) as PlatformError;

      expect(error.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(error.details).toMatchObject({ field: "direction" });
      expect(createInbound.commands).toHaveLength(0);
      expect(createOutbound.commands).toHaveLength(0);
    });
  });

  describe("TC-CRED-DIR-APP-3 轮换按方向分派", () => {
    it("目录查到入向 → 走入向轮换用例（**有**双活窗口）", async () => {
      directory.items.set(FIXTURE.credential_id, view({ direction: "inbound" }));
      const rotate = new RotateCredentialUseCase(directory, rotateInbound, rotateOutbound);

      const result = await rotate.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      expect(rotateInbound.commands).toHaveLength(1);
      expect(rotateOutbound.commands).toHaveLength(0);
      expect(result.grace_until).toBe("2026-01-01T00:01:00.000Z");
    });

    it("目录查到出向 → 走出向轮换用例（**无**双活窗口）", async () => {
      directory.items.set(FIXTURE.credential_id, view({ direction: "outbound" }));
      const rotate = new RotateCredentialUseCase(directory, rotateInbound, rotateOutbound);

      const result = await rotate.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      expect(rotateOutbound.commands).toHaveLength(1);
      expect(rotateInbound.commands).toHaveLength(0);
      expect(result.grace_until).toBeUndefined();
    });

    it("凭证不存在 → 10004，两个用例都不调用", async () => {
      const rotate = new RotateCredentialUseCase(directory, rotateInbound, rotateOutbound);

      await expect(
        rotate.execute({ agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id }, ctx),
      ).rejects.toMatchObject({ code: ERROR_CODES.NOT_FOUND });
      expect(rotateInbound.commands).toHaveLength(0);
      expect(rotateOutbound.commands).toHaveLength(0);
    });
  });

  describe("TC-CRED-DIR-APP-4 吊销按方向分派", () => {
    it("目录查到入向 → 走入向吊销用例", async () => {
      directory.items.set(FIXTURE.credential_id, view({ direction: "inbound" }));
      const revoke = new RevokeCredentialUseCase(directory, revokeInbound, revokeOutbound);

      const result = await revoke.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      expect(revokeInbound.commands).toHaveLength(1);
      expect(revokeOutbound.commands).toHaveLength(0);
      expect(result.changed).toBe(true);
    });

    it("目录查到出向 → 走出向吊销用例", async () => {
      directory.items.set(FIXTURE.credential_id, view({ direction: "outbound" }));
      const revoke = new RevokeCredentialUseCase(directory, revokeInbound, revokeOutbound);

      await revoke.execute(
        { agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id },
        ctx,
      );

      expect(revokeOutbound.commands).toHaveLength(1);
      expect(revokeInbound.commands).toHaveLength(0);
    });

    it("凭证不存在 → 10004，两个用例都不调用", async () => {
      const revoke = new RevokeCredentialUseCase(directory, revokeInbound, revokeOutbound);

      await expect(
        revoke.execute({ agent_id: FIXTURE.agent_id, credential_id: FIXTURE.credential_id }, ctx),
      ).rejects.toMatchObject({ code: ERROR_CODES.NOT_FOUND });
      expect(revokeInbound.commands).toHaveLength(0);
      expect(revokeOutbound.commands).toHaveLength(0);
    });
  });

  describe("TC-CRED-DIR-APP-5 明文边界", () => {
    it("列表结果里**只有**展示字段，没有明文 / 密文 / 哈希", async () => {
      directory.items.set(FIXTURE.credential_id, view());
      const list = new ListCredentialsUseCase(directory);

      const result = await list.execute(
        { agent_id: FIXTURE.agent_id, page: 1, page_size: 20 },
        ctx,
      );

      const serialized = JSON.stringify(result.items);
      expect(serialized).not.toContain("ciphertext");
      expect(serialized).not.toContain("key_hash");
      expect(serialized).not.toContain("secret_ref");
      expect(Object.keys(result.items[0]!).sort()).toEqual([
        "agent_id",
        "created_at",
        "direction",
        "expires_at",
        "id",
        "key_prefix",
        "last_used_at",
        "status",
        "type",
      ]);
    });
  });
});
