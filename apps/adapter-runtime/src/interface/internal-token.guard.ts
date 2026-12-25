/**
 * 内部令牌的**逐字比对**守卫。
 *
 * 契约依据：
 *   - `docs/contracts/adapter-runtime.md` §5（认证）、§6（错误口径：令牌缺失 / 不匹配 → `40002`）；
 *   - `docs/adr/0019-adapter-host-process-and-internal-rpc.md` §二（`internalToken` 是服务间令牌）；
 *   - `docs/adr/0014-platform-is-not-an-agent.md`（内部令牌不对外）。
 *
 * ## 令牌是**不透明**的
 *
 * 宿主只做**逐字比对**：不解析、不解释、不从中提取任何信息。
 * 把它做成 JWT 只会带来"解出来能看"的诱惑，而收益是零。
 *
 * ## 为什么用**摘要后**的定长比较
 *
 * `crypto.timingSafeEqual` 要求两个缓冲区**等长**，直接用它就得先比长度——
 * 那会把"令牌长度"变成一个可测量的侧信道。所以这里先对两边各做一次
 * SHA-256（输出恒为 32 字节），再对摘要做定长比较：
 * 长度信息被抹掉，比较本身是定时的。
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { CanActivate, ExecutionContext, Inject, Injectable } from "@nestjs/common";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

import { INTERNAL_TOKEN } from "./tokens";

/** 最小请求结构（只取需要的头）。 */
interface AuthenticatedRequestLike {
  readonly headers: Record<string, string | string[] | undefined>;
}

@Injectable()
export class InternalTokenGuard implements CanActivate {
  constructor(@Inject(INTERNAL_TOKEN) private readonly token: string) {}

  /**
   * 校验 `Authorization: Bearer <token>`。
   *
   * @throws PlatformError `40002 UNAUTHENTICATED`（缺失 / 不匹配 / 格式不对）。
   */
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequestLike>();
    const provided = readBearerToken(request.headers);
    if (provided === undefined || !constantTimeEquals(provided, this.token)) {
      // **不区分**"没带"与"带错了"：对外只说"未认证"。
      // 区分开等于给攻击者一个"我的令牌格式对不对"的反馈通道。
      throw new PlatformError(ERROR_CODES.UNAUTHENTICATED, "未认证", {
        reason: "internal_token_invalid",
      });
    }
    return true;
  }
}

/**
 * 读 `Authorization: Bearer <token>`。
 *
 * 大小写不敏感地匹配 `bearer` 前缀（RFC 6750 规定 scheme 大小写不敏感），
 * 但**令牌本身逐字比对**——大小写敏感。
 */
function readBearerToken(
  headers: Record<string, string | string[] | undefined>,
): string | undefined {
  const raw = headerValue(headers, "authorization");
  if (raw === undefined) {
    return undefined;
  }
  const separator = raw.indexOf(" ");
  if (separator < 0) {
    return undefined;
  }
  const scheme = raw.slice(0, separator);
  if (scheme.toLowerCase() !== "bearer") {
    return undefined;
  }
  const token = raw.slice(separator + 1).trim();
  return token.length === 0 ? undefined : token;
}

/** 取请求头（大小写不敏感；数组取第一项）。 */
function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const direct = headers[name] ?? headers[name.toLowerCase()];
  if (typeof direct === "string") {
    return direct;
  }
  if (Array.isArray(direct)) {
    return direct[0];
  }
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) {
      continue;
    }
    if (typeof value === "string") {
      return value;
    }
    if (Array.isArray(value)) {
      return value[0];
    }
  }
  return undefined;
}

/**
 * 定长、定时的相等比较。
 *
 * 两边先各自取 SHA-256 摘要——摘要恒为 32 字节，于是长度信息不泄漏，
 * `timingSafeEqual` 的"等长"前提也自动满足。
 */
function constantTimeEquals(left: string, right: string): boolean {
  const a = createHash("sha256").update(left, "utf8").digest();
  const b = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(a, b);
}
