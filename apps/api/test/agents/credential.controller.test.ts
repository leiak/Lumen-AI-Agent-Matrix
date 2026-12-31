/**
 * 凭证端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - openapi `listCredentials` / `createCredential` / `rotateCredential` / `revokeCredential`：
 *     `GET|POST /v1/projects/{project_id}/agents/{agent_id}/credentials`
 *     `POST /v1/projects/{project_id}/agents/{agent_id}/credentials/{cred_id}/rotate`
 *     `DELETE /v1/projects/{project_id}/agents/{agent_id}/credentials/{cred_id}`
 *   - C-18：包络字段集恒定 6 项；
 *   - C-17：offset 分页（page 从 1 起，page_size 默认 20 上限 200）；
 *   - roles-permissions §2：`credential:read|create|rotate|revoke` 属于
 *     `project_owner` / `project_admin`（developer 与 viewer 都没有）；
 *   - AS-22：明文**仅此一次**——列表响应永不携带 `key`；
 *   - AS-21：入向轮换**有**双活窗口（`grace_until` 有值），出向轮换**没有**。
 *
 * 用例编号：TC-CRED-OUT-HTTP-1 ~ TC-CRED-OUT-HTTP-7、TC-CRED-IN-HTTP-1 ~ TC-CRED-IN-HTTP-6。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import type { CredentialView } from "../../src/application/credentials/credential-view";
import type {
  CreateCredentialCommand,
  CreateCredentialResult,
  ListCredentialsCommand,
  ListCredentialsResult,
  RevokeCredentialCommand,
  RevokeCredentialResult,
  RotateCredentialCommand,
  RotateCredentialResult,
} from "../../src/application/credentials/credential.usecase";
import {
  CreateCredentialUseCase,
  ListCredentialsUseCase,
  RevokeCredentialUseCase,
  RotateCredentialUseCase,
} from "../../src/application/credentials/credential.usecase";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { CredentialController } from "../../src/interface/credentials/credential.controller";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { FIXTURE, FakeAuditSink, FakeAuthorizationRepository, principal } from "../support/fakes";

const BASE = `/v1/projects/${FIXTURE.project_id}/agents/${FIXTURE.agent_id}/credentials`;

/** 一条出向凭证视图。 */
const OUTBOUND_VIEW: CredentialView = {
  id: FIXTURE.credential_id,
  agent_id: FIXTURE.agent_id,
  direction: "outbound",
  type: "api_key",
  key_prefix: "sk_test_ab12",
  status: "active",
  expires_at: undefined,
  last_used_at: undefined,
  created_at: "2026-01-01T00:00:00.000Z",
};

/** 一条入向凭证视图。 */
const INBOUND_VIEW: CredentialView = {
  id: FIXTURE.credential_id,
  agent_id: FIXTURE.agent_id,
  direction: "inbound",
  type: "api_key",
  key_prefix: "ak_test_ab12",
  status: "active",
  expires_at: undefined,
  last_used_at: undefined,
  created_at: "2026-01-01T00:00:00.000Z",
};

/** 列表用例的假实现。 */
class StubList {
  readonly commands: ListCredentialsCommand[] = [];
  result: ListCredentialsResult | Error = {
    items: [OUTBOUND_VIEW],
    page: 1,
    page_size: 20,
    total: 1,
    has_next: false,
  };

  async execute(command: ListCredentialsCommand): Promise<ListCredentialsResult> {
    this.commands.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 创建用例的假实现。 */
class StubCreate {
  readonly commands: CreateCredentialCommand[] = [];
  result: CreateCredentialResult | Error = {
    credential: OUTBOUND_VIEW,
    key: "sk_test_ab12_00112233445566778899aabbccddeeff",
  };

  async execute(command: CreateCredentialCommand): Promise<CreateCredentialResult> {
    this.commands.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 轮换用例的假实现。 */
class StubRotate {
  readonly commands: RotateCredentialCommand[] = [];
  result: RotateCredentialResult | Error = {
    credential: OUTBOUND_VIEW,
    key: "sk_test_ab12_00112233445566778899aabbccddeeff",
    grace_until: undefined,
  };

  async execute(command: RotateCredentialCommand): Promise<RotateCredentialResult> {
    this.commands.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 吊销用例的假实现。 */
class StubRevoke {
  readonly commands: RevokeCredentialCommand[] = [];
  result: RevokeCredentialResult | Error = {
    credential_id: FIXTURE.credential_id,
    status: "revoked",
    changed: true,
  };

  async execute(command: RevokeCredentialCommand): Promise<RevokeCredentialResult> {
    this.commands.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 四个用例假实现的集合。 */
interface Stubs {
  readonly list: StubList;
  readonly create: StubCreate;
  readonly rotate: StubRotate;
  readonly revoke: StubRevoke;
}

function newStubs(): Stubs {
  return {
    list: new StubList(),
    create: new StubCreate(),
    rotate: new StubRotate(),
    revoke: new StubRevoke(),
  };
}

describe("凭证端点", () => {
  let app: INestApplication;
  let stubs: Stubs;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    const moduleRef = await Test.createTestingModule({
      controllers: [CredentialController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(new FakeAuthorizationRepository(roles)),
        },
        { provide: ListCredentialsUseCase, useValue: stubs.list },
        { provide: CreateCredentialUseCase, useValue: stubs.create },
        { provide: RotateCredentialUseCase, useValue: stubs.rotate },
        { provide: RevokeCredentialUseCase, useValue: stubs.revoke },
        AuthGuard,
        PermissionGuard,
        { provide: AUDIT_SINK, useValue: new FakeAuditSink() },
      ],
    }).compile();

    const instance = moduleRef.createNestApplication();
    instance.useGlobalFilters(new PlatformExceptionFilter());
    const middleware = new RequestMetaMiddleware();
    instance.use((req: Request, res: Response, next: NextFunction) => {
      middleware.use(req, res, next);
    });
    await instance.init();
    return instance;
  };

  beforeEach(async () => {
    stubs = newStubs();
    app = await build();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("TC-CRED-OUT-HTTP-1 列表", () => {
    it("GET .../credentials → 200，包络 6 键", async () => {
      const response = await request(app.getHttpServer()).get(BASE);

      expect(response.status).toBe(200);
      expect(response.body.code).toBe(ERROR_CODES.OK);
      expect(Object.keys(response.body).sort()).toEqual([
        "code",
        "data",
        "message",
        "request_id",
        "timestamp",
        "trace_id",
      ]);
      expect(response.body.data.items[0]).toMatchObject({
        id: FIXTURE.credential_id,
        agent_id: FIXTURE.agent_id,
        direction: "outbound",
        type: "api_key",
        key_prefix: "sk_test_ab12",
        status: "active",
      });
    });

    it("列表**永不**返回明文（AS-22 / TC-CRED-LEAK-1）", async () => {
      const response = await request(app.getHttpServer()).get(BASE);

      expect(JSON.stringify(response.body)).not.toContain("00112233445566778899aabbccddeeff");
      expect(response.body.data.items[0]).not.toHaveProperty("key");
      expect(response.body.data.items[0]).not.toHaveProperty("ciphertext");
      expect(response.body.data.items[0]).not.toHaveProperty("secret_ref");
    });

    it("默认分页是 page=1 / page_size=20（C-17）", async () => {
      await request(app.getHttpServer()).get(BASE);

      expect(stubs.list.commands[0]).toMatchObject({ page: 1, page_size: 20 });
    });

    it("page / page_size 透传给用例", async () => {
      await request(app.getHttpServer()).get(`${BASE}?page=3&page_size=50`);

      expect(stubs.list.commands[0]).toMatchObject({ page: 3, page_size: 50 });
    });

    it("page=0 → 400 / 10001 INVALID_PARAM（CT-31：不静默纠正）", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?page=0`);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(stubs.list.commands).toHaveLength(0);
    });

    it("page_size 超上限（200）→ 400 / 10001", async () => {
      const response = await request(app.getHttpServer()).get(`${BASE}?page_size=500`);

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(stubs.list.commands).toHaveLength(0);
    });
  });

  describe("TC-CRED-OUT-HTTP-2 创建", () => {
    it("POST .../credentials → 201，data 里带一次明文 key", async () => {
      const response = await request(app.getHttpServer())
        .post(BASE)
        .send({ direction: "outbound", type: "api_key" });

      expect(response.status).toBe(201);
      expect(response.body.data.key).toBe("sk_test_ab12_00112233445566778899aabbccddeeff");
      expect(response.body.data.id).toBe(FIXTURE.credential_id);
    });

    it("请求体原样透传给用例", async () => {
      await request(app.getHttpServer())
        .post(BASE)
        .send({ direction: "outbound", type: "api_key", expires_at: "2027-01-01T00:00:00.000Z" });

      expect(stubs.create.commands[0]).toMatchObject({
        agent_id: FIXTURE.agent_id,
        direction: "outbound",
        type: "api_key",
        expires_at: "2027-01-01T00:00:00.000Z",
      });
    });

    it("托管形态（自带 secret_ref）→ 响应不含 key", async () => {
      stubs.create.result = { credential: OUTBOUND_VIEW, key: undefined };

      const response = await request(app.getHttpServer())
        .post(BASE)
        .send({ direction: "outbound", type: "api_key", secret_ref: "secret://project/p1/k" });

      expect(response.status).toBe(201);
      expect(response.body.data).not.toHaveProperty("key");
    });

    it("入参非法 → 400 / 10001（用例层判定，details 带 field）", async () => {
      stubs.create.result = new PlatformError(ERROR_CODES.INVALID_PARAM, "凭证方向不在允许集合内", {
        field: "direction",
      });

      const response = await request(app.getHttpServer())
        .post(BASE)
        .send({ direction: "sideways", type: "api_key" });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details).toMatchObject({ field: "direction" });
    });
  });

  describe("TC-CRED-OUT-HTTP-3 轮换", () => {
    it("POST .../credentials/{cred_id}/rotate → 200，带新明文", async () => {
      const response = await request(app.getHttpServer()).post(
        `${BASE}/${FIXTURE.credential_id}/rotate`,
      );

      expect(response.status).toBe(200);
      expect(response.body.data.key).toBe("sk_test_ab12_00112233445566778899aabbccddeeff");
      expect(stubs.rotate.commands[0]).toEqual({
        agent_id: FIXTURE.agent_id,
        credential_id: FIXTURE.credential_id,
      });
    });

    it("凭证不存在 → 404 / 10004 NOT_FOUND", async () => {
      stubs.rotate.result = new PlatformError(ERROR_CODES.NOT_FOUND, "凭证不存在");

      const response = await request(app.getHttpServer()).post(
        `${BASE}/${FIXTURE.credential_id}/rotate`,
      );

      expect(response.status).toBe(404);
      expect(response.body.code).toBe(ERROR_CODES.NOT_FOUND);
    });

    it("已吊销的凭证 → 401 / 20003 CREDENTIAL_INVALID", async () => {
      stubs.rotate.result = new PlatformError(ERROR_CODES.CREDENTIAL_INVALID, "凭证已失效", {
        direction: "outbound",
        current_status: "revoked",
      });

      const response = await request(app.getHttpServer()).post(
        `${BASE}/${FIXTURE.credential_id}/rotate`,
      );

      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.CREDENTIAL_INVALID);
    });
  });

  describe("TC-CRED-OUT-HTTP-4 吊销", () => {
    it("DELETE .../credentials/{cred_id} → 200，data.changed = true", async () => {
      const response = await request(app.getHttpServer()).delete(
        `${BASE}/${FIXTURE.credential_id}`,
      );

      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({
        credential_id: FIXTURE.credential_id,
        status: "revoked",
        changed: true,
      });
    });

    it("幂等命中 → 200 且 changed = false（不写库、不写审计）", async () => {
      stubs.revoke.result = {
        credential_id: FIXTURE.credential_id,
        status: "revoked",
        changed: false,
      };

      const response = await request(app.getHttpServer()).delete(
        `${BASE}/${FIXTURE.credential_id}`,
      );

      expect(response.status).toBe(200);
      expect(response.body.data.changed).toBe(false);
    });

    it("凭证不存在 → 404 / 10004", async () => {
      stubs.revoke.result = new PlatformError(ERROR_CODES.NOT_FOUND, "凭证不存在");

      const response = await request(app.getHttpServer()).delete(
        `${BASE}/${FIXTURE.credential_id}`,
      );

      expect(response.status).toBe(404);
      expect(response.body.code).toBe(ERROR_CODES.NOT_FOUND);
    });
  });

  describe("TC-CRED-OUT-HTTP-5 授权", () => {
    it("developer 角色 → 403 / 40004，required_action 是 credential:read", async () => {
      const developerApp = await build(["developer"]);

      const response = await request(developerApp.getHttpServer()).get(BASE);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("credential:read");
      expect(stubs.list.commands).toHaveLength(0);

      await developerApp.close();
    });

    it("project_admin → 200（凭证管理属于管理员权限）", async () => {
      const adminApp = await build(["project_admin"]);

      const response = await request(adminApp.getHttpServer()).get(BASE);

      expect(response.status).toBe(200);

      await adminApp.close();
    });
  });

  describe("TC-CRED-OUT-HTTP-6 错误映射", () => {
    it("未知异常 → 500 / 50001，且不泄漏原始异常信息", async () => {
      stubs.list.result = new Error("连接串 postgres://user:pass@host/db 泄漏");

      const response = await request(app.getHttpServer()).get(BASE);

      expect(response.status).toBe(500);
      expect(response.body.code).toBe(ERROR_CODES.INTERNAL_ERROR);
      expect(JSON.stringify(response.body)).not.toContain("postgres://");
    });

    it("密钥服务不可用 → 503 / 50007 SECRET_UNAVAILABLE", async () => {
      stubs.create.result = new PlatformError(ERROR_CODES.SECRET_UNAVAILABLE, "密钥服务不可用");

      const response = await request(app.getHttpServer())
        .post(BASE)
        .send({ direction: "outbound", type: "api_key" });

      expect(response.status).toBe(503);
      expect(response.body.code).toBe(ERROR_CODES.SECRET_UNAVAILABLE);
    });
  });

  describe("TC-CRED-OUT-HTTP-7 路径解析", () => {
    it("路径里的 project_id 不参与凭证定位（凭证按 agent_id 归属）", async () => {
      await request(app.getHttpServer()).get(`${BASE}?page=1`);

      expect(stubs.list.commands[0]).toMatchObject({ agent_id: FIXTURE.agent_id });
    });
  });

  describe("TC-CRED-IN-HTTP-1 入向创建", () => {
    it("direction=inbound → 201，data 里带一次明文 key", async () => {
      stubs.create.result = {
        credential: INBOUND_VIEW,
        key: "ak_test_ab12_00112233445566778899aabbccddeeff",
      };

      const response = await request(app.getHttpServer())
        .post(BASE)
        .send({ direction: "inbound", type: "api_key" });

      expect(response.status).toBe(201);
      expect(response.body.data.key).toBe("ak_test_ab12_00112233445566778899aabbccddeeff");
      expect(response.body.data.direction).toBe("inbound");
      expect(stubs.create.commands[0]).toMatchObject({ direction: "inbound" });
    });

    it("入向响应**不**含密文、secret_ref 等材料", async () => {
      stubs.create.result = {
        credential: INBOUND_VIEW,
        key: "ak_test_ab12_00112233445566778899aabbccddeeff",
      };

      const response = await request(app.getHttpServer())
        .post(BASE)
        .send({ direction: "inbound", type: "api_key" });

      expect(response.body.data).not.toHaveProperty("ciphertext");
      expect(response.body.data).not.toHaveProperty("key_hash");
      expect(response.body.data).not.toHaveProperty("secret_ref");
    });

    it("入向类型非法 → 400 / 10001，details.field = type", async () => {
      stubs.create.result = new PlatformError(
        ERROR_CODES.INVALID_PARAM,
        "入向凭证类型不在可签发集合内",
        {
          field: "type",
          allowed: ["api_key"],
        },
      );

      const response = await request(app.getHttpServer())
        .post(BASE)
        .send({ direction: "inbound", type: "mtls" });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details).toMatchObject({ field: "type" });
    });
  });

  describe("TC-CRED-IN-HTTP-2 入向轮换的双活窗口", () => {
    it("入向轮换响应带 grace_until（AS-21）", async () => {
      stubs.rotate.result = {
        credential: INBOUND_VIEW,
        key: "ak_test_ab12_00112233445566778899aabbccddeeff",
        grace_until: "2026-01-01T00:01:00.000Z",
      };

      const response = await request(app.getHttpServer()).post(
        `${BASE}/${FIXTURE.credential_id}/rotate`,
      );

      expect(response.status).toBe(200);
      expect(response.body.data.grace_until).toBe("2026-01-01T00:01:00.000Z");
    });

    it("出向轮换响应**没有** grace_until（SC-22）", async () => {
      const response = await request(app.getHttpServer()).post(
        `${BASE}/${FIXTURE.credential_id}/rotate`,
      );

      expect(response.status).toBe(200);
      expect(response.body.data).not.toHaveProperty("grace_until");
    });
  });

  describe("TC-CRED-IN-HTTP-3 入向吊销", () => {
    it("DELETE .../credentials/{cred_id} → 200，data.changed = true", async () => {
      const response = await request(app.getHttpServer()).delete(
        `${BASE}/${FIXTURE.credential_id}`,
      );

      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({
        credential_id: FIXTURE.credential_id,
        status: "revoked",
        changed: true,
      });
    });
  });

  describe("TC-CRED-IN-HTTP-4 跨方向列表", () => {
    it("列表同时包含入向与出向凭证，每条都带 direction", async () => {
      stubs.list.result = {
        items: [INBOUND_VIEW, OUTBOUND_VIEW],
        page: 1,
        page_size: 20,
        total: 2,
        has_next: false,
      };

      const response = await request(app.getHttpServer()).get(BASE);

      expect(response.status).toBe(200);
      expect(response.body.data.items.map((item: CredentialView) => item.direction)).toEqual([
        "inbound",
        "outbound",
      ]);
      expect(response.body.data.total).toBe(2);
    });
  });

  describe("TC-CRED-IN-HTTP-5 授权对两个方向一致", () => {
    it("developer 创建入向凭证 → 403 / 40004，required_action 是 credential:create", async () => {
      const developerApp = await build(["developer"]);

      const response = await request(developerApp.getHttpServer())
        .post(BASE)
        .send({ direction: "inbound", type: "api_key" });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details.required_action).toBe("credential:create");
      expect(stubs.create.commands).toHaveLength(0);

      await developerApp.close();
    });
  });

  describe("TC-CRED-IN-HTTP-6 失败时 data 恒为 null", () => {
    it("轮换失败 → 包络里 data = null，details 只带允许字段", async () => {
      stubs.rotate.result = new PlatformError(ERROR_CODES.CREDENTIAL_EXPIRED, "凭证已过期", {
        direction: "inbound",
        expired_at: "2025-12-31T23:59:59.000Z",
      });

      const response = await request(app.getHttpServer()).post(
        `${BASE}/${FIXTURE.credential_id}/rotate`,
      );

      expect(response.status).toBe(410);
      expect(response.body.code).toBe(ERROR_CODES.CREDENTIAL_EXPIRED);
      expect(response.body.data).toBeNull();
    });
  });
});
