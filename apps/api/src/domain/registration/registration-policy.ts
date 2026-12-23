/**
 * 注册结果判定（纯函数）。
 *
 * **裁决来源**：C-16（`manifest_hash` 幂等）+ C-06（名称唯一性作用域为租户）+
 * TC-REG-NAME-1 / TC-REG-NAME-2 / TC-REG-IDEM-1 / TC-REG-IDEM-2。
 *
 * 为什么把判定单独抽成纯函数：
 *   判定要读库（有没有同名 agent、有没有同版本、hash 是否一致），
 *   但**判定本身**是纯逻辑。把它从"查库 + 落库"的用例里剥出来，
 *   一来分支可以穷举测试（不需要数据库），二来"什么时候算冲突"这条
 *   规则只有一个地方定义，不会出现"接口层判一次、用例层再判一次"。
 *
 * 判定顺序（顺序本身就是规则，改动会让语义漂移）：
 *   ① 同名 agent 不存在 → 新建；
 *   ② 同名 agent 存在但**不属于本项目** → `20005`（C-06：名称在**租户**内唯一，
 *      别的项目先注册了同一个名字，后来的注册拿不到它）；
 *   ③ 同名 agent 属于本项目、同版本不存在 → 复用目录条目，新建版本；
 *   ④ 同版本存在且 `manifest_hash` **相同** → 幂等命中（HTTP 200，`idempotent=true`）；
 *   ⑤ 同版本存在但 `manifest_hash` **不同** → `20002`。
 */

/** 已知存在的同租户 agent（目录条目）。 */
export interface ExistingAgent {
  readonly agent_id: string;
  readonly name: string;
}

/** 已知存在的版本。 */
export interface ExistingVersion {
  readonly version_id: string;
  readonly version: string;
  readonly manifest_hash: string;
  readonly deployment_id?: string;
  readonly instance_id?: string;
  readonly environment_id?: string;
}

/** 判定所需的输入。 */
export interface RegistrationSubject {
  /** Manifest 中的 `agent.name`。 */
  readonly name: string;
  /** Manifest 中的 `agent.version`。 */
  readonly version: string;
  /** 本次 Manifest 的内容哈希（C-16 的比较依据）。 */
  readonly manifest_hash: string;
  /** 同租户内是否已存在同名 agent。 */
  readonly existingAgent: ExistingAgent | null;
  /** 该 agent 是否已经部署在**本项目**里。 */
  readonly deployedInProject: boolean;
  /** 本项目下该 agent 是否已有同版本号。 */
  readonly existingVersion: ExistingVersion | null;
}

export type RegistrationDecision =
  /** 新建 agent（目录条目）。 */
  | { readonly kind: "create_agent" }
  /** 复用已有目录条目，新建版本 + 部署 + 实例。 */
  | { readonly kind: "create_version"; readonly agent_id: string }
  /** 幂等命中：同 agent + 同 version + 同 hash。 */
  | {
      readonly kind: "idempotent";
      readonly agent_id: string;
      readonly version_id: string;
      readonly deployment_id?: string;
      readonly instance_id?: string;
      readonly environment_id?: string;
    }
  /** 版本冲突：同 version 不同 hash → `20002`。 */
  | {
      readonly kind: "version_conflict";
      readonly agent_id: string;
      readonly version: string;
      readonly manifest_hash: string;
    }
  /** 名称冲突：同名 agent 已属于别的项目 → `20005`。 */
  | { readonly kind: "name_conflict"; readonly name: string; readonly existing_agent_id: string };

/** 判定一次注册请求的结果。 */
export function decideRegistration(subject: RegistrationSubject): RegistrationDecision {
  const agent = subject.existingAgent;

  // ① 同名 agent 不存在 → 新建
  if (!agent) {
    return { kind: "create_agent" };
  }

  // ② 同名 agent 存在但不属于本项目 → 名称冲突
  if (!subject.deployedInProject) {
    return { kind: "name_conflict", name: subject.name, existing_agent_id: agent.agent_id };
  }

  const version = subject.existingVersion;

  // ③ 同项目、同名，但版本号是新的 → 复用目录条目，新建版本
  if (!version) {
    return { kind: "create_version", agent_id: agent.agent_id };
  }

  // ④ 同版本 + 同 hash → 幂等命中
  if (version.manifest_hash === subject.manifest_hash) {
    const decision: {
      kind: "idempotent";
      agent_id: string;
      version_id: string;
      deployment_id?: string;
      instance_id?: string;
      environment_id?: string;
    } = {
      kind: "idempotent",
      agent_id: agent.agent_id,
      version_id: version.version_id,
    };
    if (version.deployment_id !== undefined) {
      decision.deployment_id = version.deployment_id;
    }
    if (version.instance_id !== undefined) {
      decision.instance_id = version.instance_id;
    }
    if (version.environment_id !== undefined) {
      decision.environment_id = version.environment_id;
    }
    return decision;
  }

  // ⑤ 同版本不同 hash → 版本冲突
  return {
    kind: "version_conflict",
    agent_id: agent.agent_id,
    version: subject.version,
    manifest_hash: subject.manifest_hash,
  };
}
