/**
 * 凭证端点的**统一用例**（门面层）。
 *
 * 契约依据：`docs/contracts/openapi.yaml` 的 `listCredentials` / `createCredential` /
 * `rotateCredential` / `revokeCredential`、`docs/contracts/api-index.md` §8（端点矩阵）、
 * `docs/platform/console-views.md` §4 与 §5.5。
 *
 * ## 这一层解决什么
 *
 * 凭证端点的路径**不带方向**，但凭证分存两张表。因此端点必须先回答
 * "这条凭证是哪个方向的"，才能落到对应的生命周期用例上：
 *
 * | 端点             | 分派依据               | 落到                                     |
 * | ---------------- | ---------------------- | ---------------------------------------- |
 * | `createCredential` | 请求体的 `direction` | 入向 / 出向创建用例                      |
 * | `rotateCredential` | 目录查到的 `direction` | 入向 / 出向轮换用例（双活窗口语义相反）  |
 * | `revokeCredential` | 目录查到的 `direction` | 入向 / 出向吊销用例                      |
 * | `listCredentials`  | —                    | 凭证目录（跨方向 UNION 读模型）          |
 *
 * ## 为什么门面依赖"行为接口"而不是具体类
 *
 * 下面这六个接口（`InboundCredentialCreator` 等）只描述**行为**，
 * 不绑定实现类。这样用例层与接口层都能注入替身做测试，
 * 门面本身也不必知道"入向创建"到底由哪个类实现。
 *
 * 本文件属于 `application` 层：不含 SQL、不含 NestJS 装饰器。
 */

import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";
import type { RequestContext } from "@agentvisor/tenancy";

import type { CredentialDirectory } from "./credential-directory";
import type { CredentialView } from "./credential-view";
import type {
  CreateInboundCredentialCommand,
  CreateInboundCredentialResult,
  RevokeInboundCredentialCommand,
  RevokeInboundCredentialResult,
  RotateInboundCredentialCommand,
  RotateInboundCredentialResult,
} from "./inbound-credential.usecase";
import type {
  CreateOutboundCredentialCommand,
  CreateOutboundCredentialResult,
  RevokeOutboundCredentialCommand,
  RevokeOutboundCredentialResult,
  RotateOutboundCredentialCommand,
  RotateOutboundCredentialResult,
} from "./outbound-credential.usecase";

/** 入向创建（行为接口）。 */
export interface InboundCredentialCreator {
  execute(
    command: CreateInboundCredentialCommand,
    ctx: RequestContext,
  ): Promise<CreateInboundCredentialResult>;
}

/** 出向创建（行为接口）。 */
export interface OutboundCredentialCreator {
  execute(
    command: CreateOutboundCredentialCommand,
    ctx: RequestContext,
  ): Promise<CreateOutboundCredentialResult>;
}

/** 入向轮换（行为接口）。 */
export interface InboundCredentialRotator {
  execute(
    command: RotateInboundCredentialCommand,
    ctx: RequestContext,
  ): Promise<RotateInboundCredentialResult>;
}

/** 出向轮换（行为接口）。 */
export interface OutboundCredentialRotator {
  execute(
    command: RotateOutboundCredentialCommand,
    ctx: RequestContext,
  ): Promise<RotateOutboundCredentialResult>;
}

/** 入向吊销（行为接口）。 */
export interface InboundCredentialRevoker {
  execute(
    command: RevokeInboundCredentialCommand,
    ctx: RequestContext,
  ): Promise<RevokeInboundCredentialResult>;
}

/** 出向吊销（行为接口）。 */
export interface OutboundCredentialRevoker {
  execute(
    command: RevokeOutboundCredentialCommand,
    ctx: RequestContext,
  ): Promise<RevokeOutboundCredentialResult>;
}

/** 创建命令（跨方向统一）。 */
export interface CreateCredentialCommand {
  readonly agent_id: string;
  readonly direction: string;
  readonly type: string;
  readonly secret_ref?: string | undefined;
  readonly header?: string | undefined;
  readonly expires_at?: string | undefined;
}

/** 创建结果。 */
export interface CreateCredentialResult {
  readonly credential: CredentialView;
  /** 明文，**仅此一次**；托管形态（平台从未持有明文）下为 `undefined`。 */
  readonly key: string | undefined;
}

/** 轮换命令。 */
export interface RotateCredentialCommand {
  readonly agent_id: string;
  readonly credential_id: string;
}

/** 轮换结果。 */
export interface RotateCredentialResult {
  readonly credential: CredentialView;
  readonly key: string;
  /**
   * 双活窗口截止时刻。
   *
   * 入向轮换**有**窗口；出向轮换恒为 `undefined`（SC-22：旧密文立即作废）。
   */
  readonly grace_until: string | undefined;
}

/** 吊销命令。 */
export interface RevokeCredentialCommand {
  readonly agent_id: string;
  readonly credential_id: string;
}

/** 吊销结果。 */
export interface RevokeCredentialResult {
  readonly credential_id: string;
  readonly status: string;
  /** true = 本次真的发生了状态变更；false = 幂等命中（状态未变）。 */
  readonly changed: boolean;
}

/** 列表命令。 */
export interface ListCredentialsCommand {
  readonly agent_id: string;
  readonly page: number;
  readonly page_size: number;
}

/** 列表结果（offset 分页，C-17）。 */
export interface ListCredentialsResult {
  readonly items: CredentialView[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly has_next: boolean;
}

/** 全局排序比较器：`created_at DESC, id DESC`。 */
function compareViews(left: CredentialView, right: CredentialView): number {
  if (left.created_at !== right.created_at) {
    return left.created_at < right.created_at ? 1 : -1;
  }
  if (left.id === right.id) {
    return 0;
  }
  return left.id < right.id ? 1 : -1;
}

/**
 * 创建凭证（按 `direction` 分派）。
 *
 * `direction` 非法 → `10001`，**两个**方向的用例都不会被调用。
 */
export class CreateCredentialUseCase {
  constructor(
    private readonly inbound: InboundCredentialCreator,
    private readonly outbound: OutboundCredentialCreator,
  ) {}

  async execute(
    command: CreateCredentialCommand,
    ctx: RequestContext,
  ): Promise<CreateCredentialResult> {
    if (command.direction === "inbound") {
      const result = await this.inbound.execute(
        {
          agent_id: command.agent_id,
          direction: "inbound",
          type: command.type,
          secret_ref: command.secret_ref,
          header: command.header,
          expires_at: command.expires_at,
        },
        ctx,
      );
      return { credential: result.credential, key: result.key };
    }
    if (command.direction === "outbound") {
      const result = await this.outbound.execute(
        {
          agent_id: command.agent_id,
          direction: "outbound",
          type: command.type,
          secret_ref: command.secret_ref,
          header: command.header,
          expires_at: command.expires_at,
        },
        ctx,
      );
      return { credential: result.credential, key: result.key };
    }
    throw new PlatformError(ERROR_CODES.INVALID_PARAM, "凭证方向不在允许集合内", {
      field: "direction",
      supported: ["inbound", "outbound"],
    });
  }
}

/**
 * 轮换凭证（按**目录查到的方向**分派）。
 *
 * 凭证不存在 → `10004`，两个方向的用例都不会被调用。
 */
export class RotateCredentialUseCase {
  constructor(
    private readonly directory: CredentialDirectory,
    private readonly inbound: InboundCredentialRotator,
    private readonly outbound: OutboundCredentialRotator,
  ) {}

  async execute(
    command: RotateCredentialCommand,
    ctx: RequestContext,
  ): Promise<RotateCredentialResult> {
    const found = await this.directory.findById(ctx, command.agent_id, command.credential_id);
    if (found === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "凭证不存在");
    }
    if (found.direction === "inbound") {
      const result = await this.inbound.execute(command, ctx);
      return { credential: result.credential, key: result.key, grace_until: result.grace_until };
    }
    const result = await this.outbound.execute(command, ctx);
    return { credential: result.credential, key: result.key, grace_until: result.grace_until };
  }
}

/**
 * 吊销凭证（按**目录查到的方向**分派）。
 *
 * 凭证不存在 → `10004`，两个方向的用例都不会被调用。
 */
export class RevokeCredentialUseCase {
  constructor(
    private readonly directory: CredentialDirectory,
    private readonly inbound: InboundCredentialRevoker,
    private readonly outbound: OutboundCredentialRevoker,
  ) {}

  async execute(
    command: RevokeCredentialCommand,
    ctx: RequestContext,
  ): Promise<RevokeCredentialResult> {
    const found = await this.directory.findById(ctx, command.agent_id, command.credential_id);
    if (found === null) {
      throw new PlatformError(ERROR_CODES.NOT_FOUND, "凭证不存在");
    }
    if (found.direction === "inbound") {
      const result = await this.inbound.execute(command, ctx);
      return {
        credential_id: result.credential_id,
        status: result.status,
        changed: result.changed,
      };
    }
    const result = await this.outbound.execute(command, ctx);
    return {
      credential_id: result.credential_id,
      status: result.status,
      changed: result.changed,
    };
  }
}

/**
 * 列出某智能体的**全部**凭证（跨方向）。
 *
 * 排序与分页都由**凭证目录**（一条 UNION 查询）在数据层完成；
 * 这里再排一次是**幂等**的——对已经全局有序的一页再按同一比较器排序，
 * 结果不变。这样即便某个实现交回的数据顺序不对，也不会把顺序错误透给调用方。
 */
export class ListCredentialsUseCase {
  constructor(private readonly directory: CredentialDirectory) {}

  async execute(
    command: ListCredentialsCommand,
    ctx: RequestContext,
  ): Promise<ListCredentialsResult> {
    const page = command.page > 0 ? command.page : 1;
    const pageSize = command.page_size > 0 ? command.page_size : 20;
    const { items, total } = await this.directory.listByAgent(
      ctx,
      command.agent_id,
      page,
      pageSize,
    );

    return {
      items: [...items].sort(compareViews),
      page,
      page_size: pageSize,
      total,
      has_next: page * pageSize < total,
    };
  }
}
