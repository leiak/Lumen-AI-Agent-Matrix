/**
 * 自举凭证端点（HTTP 表面）测试。
 *
 * 覆盖的契约：
 *   - openapi `createBootstrapCredential` / `listBootstrapCredentials` /
 *     `revokeBootstrapCredential`：
 *     `GET|POST /v1/projects/{project_id}/bootstrap-credentials`
 *     `DELETE /v1/projects/{project_id}/bootstrap-credentials/{cred_id}`
 *   - C-18：包络字段集恒定 6 项；
 *   - C-17：offset 分页（page 从 1 起，page_size 默认 20 上限 200）；
 *   - roles-permissions §2.3 / RP-14：三个 `bootstrap_credential:*` 权限点
 *     **只属于 `project_owner`**——`project_admin` 不具备；
 *   - AS-22：明文**仅此一次**——列表响应永不携带 `key`；
 *   - AS-30：请求体只能要**更早**的 `expires_at`，超上限 → `400 / 10001`。
 *
 * 用例编号：TC-BOOT-HTTP-1 ~ TC-BOOT-HTTP-5。
 */

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { NextFunction, Request, Response } from "express";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { Role } from "@agentvisor/tenancy";

import { AuthorizationService } from "../../src/application/authorization/authorization.service";
import type {
  CreateBootstrapCredentialCommand,
  CreateBootstrapCredentialResult,
  ListBootstrapCredentialsCommand,
  ListBootstrapCredentialsResult,
  RevokeBootstrapCredentialCommand,
  RevokeBootstrapCredentialResult,
} from "../../src/application/credentials/bootstrap-credential.usecase";
import {
  CreateBootstrapCredentialUseCase,
  ListBootstrapCredentialsUseCase,
  RevokeBootstrapCredentialUseCase,
} from "../../src/application/credentials/bootstrap-credential.usecase";
import { AuthGuard } from "../../src/interface/auth/auth.guard";
import { PRINCIPAL_RESOLVER } from "../../src/interface/auth/principal-resolver";
import { BootstrapCredentialController } from "../../src/interface/credentials/bootstrap-credential.controller";
import { PlatformExceptionFilter } from "../../src/interface/http/platform-exception.filter";
import { RequestMetaMiddleware } from "../../src/interface/http/request-meta.middleware";
import { PermissionGuard } from "../../src/interface/http/permission.guard";
import { AUDIT_SINK } from "../../src/application/audit/audit-sink";
import { FIXTURE, FakeAuditSink, FakeAuthorizationRepository, principal } from "../support/fakes";

const BASE = `/v1/projects/${FIXTURE.project_id}/bootstrap-credentials`;

/** 一条自举凭证视图。 */
const VIEW = {
  id: FIXTURE.credential_id,
  type: "bootstrap" as const,
  scope: "tenant" as const,
  status: "active" as const,
  key_prefix: "ak_test_ab12",
  expires_at: "2026-01-02T00:00:00.000Z",
  last_used_at: undefined,
  created_at: "2026-01-01T00:00:00.000Z",
};

/** 列表用例的假实现。 */
class StubList {
  readonly commands: ListBootstrapCredentialsCommand[] = [];
  result: ListBootstrapCredentialsResult | Error = {
    items: [VIEW],
    page: 1,
    page_size: 20,
    total: 1,
    has_next: false,
  };

  async execute(command: ListBootstrapCredentialsCommand): Promise<ListBootstrapCredentialsResult> {
    this.commands.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 签发用例的假实现。 */
class StubCreate {
  readonly commands: CreateBootstrapCredentialCommand[] = [];
  result: CreateBootstrapCredentialResult | Error = {
    credential: VIEW,
    key: "ak_test_ab12_00112233445566778899aabbccddeeff",
  };

  async execute(
    command: CreateBootstrapCredentialCommand,
  ): Promise<CreateBootstrapCredentialResult> {
    this.commands.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

/** 吊销用例的假实现。 */
class StubRevoke {
  readonly commands: RevokeBootstrapCredentialCommand[] = [];
  result: RevokeBootstrapCredentialResult | Error = {
    credential_id: FIXTURE.credential_id,
    status: "revoked",
    changed: true,
  };

  async execute(
    command: RevokeBootstrapCredentialCommand,
  ): Promise<RevokeBootstrapCredentialResult> {
    this.commands.push(command);
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

interface Stubs {
  readonly list: StubList;
  readonly create: StubCreate;
  readonly revoke: StubRevoke;
}

function newStubs(): Stubs {
  return { list: new StubList(), create: new StubCreate(), revoke: new StubRevoke() };
}

describe("自举凭证端点", () => {
  let app: INestApplication;
  let stubs: Stubs;

  const build = async (roles: Role[] = ["project_owner"]): Promise<INestApplication> => {
    const moduleRef = await Test.createTestingModule({
      controllers: [BootstrapCredentialController],
      providers: [
        { provide: PRINCIPAL_RESOLVER, useValue: { resolve: async () => principal() } },
        {
          provide: AuthorizationService,
          useValue: new AuthorizationService(new FakeAuthorizationRepository(roles)),
        },
        { provide: ListBootstrapCredentialsUseCase, useValue: stubs.list },
        { provide: CreateBootstrapCredentialUseCase, useValue: stubs.create },
        { provide: RevokeBootstrapCredentialUseCase, useValue: stubs.revoke },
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

  describe("TC-BOOT-HTTP-1 列表", () => {
    it("GET .../bootstrap-credentials → 200，包络 6 键", async () => {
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
        type: "bootstrap",
        scope: "tenant",
        status: "active",
        key_prefix: "ak_test_ab12",
      });
    });

    it("列表**永不**返回明文（AS-22）", async () => {
      const response = await request(app.getHttpServer()).get(BASE);

      expect(JSON.stringify(response.body)).not.toContain("00112233445566778899aabbccddeeff");
      expect(response.body.data.items[0]).not.toHaveProperty("key");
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

  describe("TC-BOOT-HTTP-2 签发", () => {
    it("POST .../bootstrap-credentials → 201，data 里带一次明文 key", async () => {
      const response = await request(app.getHttpServer()).post(BASE).send({});

      expect(response.status).toBe(201);
      expect(response.body.data.key).toBe("ak_test_ab12_00112233445566778899aabbccddeeff");
      expect(response.body.data.id).toBe(FIXTURE.credential_id);
      expect(response.body.data.scope).toBe("tenant");
    });

    it("请求体的 expires_at 原样透传给用例（更早的才允许，判定在用例层）", async () => {
      await request(app.getHttpServer())
        .post(BASE)
        .send({ expires_at: "2026-01-01T06:00:00.000Z" });

      expect(stubs.create.commands[0]).toMatchObject({ expires_at: "2026-01-01T06:00:00.000Z" });
    });

    it("有效期超上限 → 400 / 10001，details 带 field=expires_at（AS-30）", async () => {
      stubs.create.result = new PlatformError(
        ERROR_CODES.INVALID_PARAM,
        "有效期超出服务端允许的范围",
        {
          field: "expires_at",
          reason: "exceeds_max_ttl",
        },
      );

      const response = await request(app.getHttpServer())
        .post(BASE)
        .send({ expires_at: "2027-01-01T00:00:00.000Z" });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(ERROR_CODES.INVALID_PARAM);
      expect(response.body.details).toMatchObject({
        field: "expires_at",
        reason: "exceeds_max_ttl",
      });
    });
  });

  describe("TC-BOOT-HTTP-3 吊销", () => {
    it("DELETE .../bootstrap-credentials/{cred_id} → 200，data 带 changed", async () => {
      const response = await request(app.getHttpServer()).delete(
        `${BASE}/${FIXTURE.credential_id}`,
      );

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({
        credential_id: FIXTURE.credential_id,
        status: "revoked",
        changed: true,
      });
      expect(stubs.revoke.commands[0]).toEqual({ credential_id: FIXTURE.credential_id });
    });

    it("幂等命中（changed=false）→ 仍是 200", async () => {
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

    it("凭证不存在 → 404 / 10004 NOT_FOUND", async () => {
      stubs.revoke.result = new PlatformError(ERROR_CODES.NOT_FOUND, "自举凭证不存在");

      const response = await request(app.getHttpServer()).delete(
        `${BASE}/${FIXTURE.credential_id}`,
      );

      expect(response.status).toBe(404);
      expect(response.body.code).toBe(ERROR_CODES.NOT_FOUND);
    });
  });

  describe("TC-BOOT-HTTP-4 权限点（RP-14：只授予 project_owner）", () => {
    it("project_owner → 三个端点都放行", async () => {
      const owner = await build(["project_owner"]);

      expect((await request(owner.getHttpServer()).get(BASE)).status).toBe(200);
      expect((await request(owner.getHttpServer()).post(BASE).send({})).status).toBe(201);
      expect(
        (await request(owner.getHttpServer()).delete(`${BASE}/${FIXTURE.credential_id}`)).status,
      ).toBe(200);

      await owner.close();
    });

    it("project_admin → 403 / 40004 ROLE_FORBIDDEN（**不具备**签发权）", async () => {
      const admin = await build(["project_admin"]);

      const response = await request(admin.getHttpServer()).post(BASE).send({});

      expect(response.status).toBe(403);
      expect(response.body.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);
      expect(response.body.details).toMatchObject({
        required_action: "bootstrap_credential:create",
      });

      await admin.close();
    });

    it("project_admin → 列表与吊销同样 403", async () => {
      const admin = await build(["project_admin"]);

      expect((await request(admin.getHttpServer()).get(BASE)).status).toBe(403);
      expect(
        (await request(admin.getHttpServer()).delete(`${BASE}/${FIXTURE.credential_id}`)).status,
      ).toBe(403);

      await admin.close();
    });
  });

  describe("TC-BOOT-HTTP-5 主体与端点不匹配", () => {
    it("只接受 user 主体——agent 主体被拒（401 / 40002，凭据类型不适用）", async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [BootstrapCredentialController],
        providers: [
          {
            provide: PRINCIPAL_RESOLVER,
            useValue: {
              resolve: async () =>
                principal({ principal_type: "agent", agent_id: FIXTURE.agent_id }),
            },
          },
          {
            provide: AuthorizationService,
            useValue: new AuthorizationService(new FakeAuthorizationRepository(["project_owner"])),
          },
          { provide: ListBootstrapCredentialsUseCase, useValue: stubs.list },
          { provide: CreateBootstrapCredentialUseCase, useValue: stubs.create },
          { provide: RevokeBootstrapCredentialUseCase, useValue: stubs.revoke },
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

      const response = await request(instance.getHttpServer()).post(BASE).send({});

      // 主体类型不匹配是**认证**阶段的形态非法（40002 / 401），
      // 不是 RBAC 判定失败（40004 / 403）——两者的重试含义不同。
      expect(response.status).toBe(401);
      expect(response.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
      expect(stubs.create.commands).toHaveLength(0);

      await instance.close();
    });
  });
});
