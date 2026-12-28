/**
 * V-10 注册向导。
 *
 * 真源：`docs/platform/console-views.md` §12、
 * `docs/contracts/openapi.yaml` 的 `AgentManifest` / `RegisterRequest` /
 * `RegisterResponse` / `ValidationResult` 与 `validateManifest` / `registerAgent`，
 * 字段语义见 `docs/contracts/agent-manifest.md`。
 *
 * ## 贯穿全页的四条规则
 *
 * ① **CV-01：控制台不持有业务口径**。`AgentManifest` 上挂着 R-01 ~ R-12 一组
 *    跨字段规则（心跳与离线超时的大小关系、`adapted` 必须声明 `adapter`、
 *    `prod` 必须 `https` …）。这些**全部**由服务端裁决，前端**一条也不复刻**。
 *    前端只做"把用户填的内容原样组装成 Manifest"这一件事。
 * ② **CV-41：校验错误逐条呈现**。一次注册可能同时违反多条规则，所以错误列表
 *    **不能只显示第一条**；默认展开状态是「第 1 条展开，其余折叠」。
 * ③ **CV-29：入向凭证明文只显示一次**。平台侧只存哈希，明文仅本次响应返回；
 *    页面必须把"仅显示一次"摆在显眼处。
 * ④ **CV-30：失败路径不读凭证**。注册失败时响应里**没有**凭证字段，
 *    前端**不得**去读它。
 *
 * ## 幂等键走**请求头**（C-70）
 *
 * `Idempotency-Key` 是 `components.parameters.idempotencyKey`（`in: header`），
 * **不能**塞进请求体——`RegisterRequest` 是 `additionalProperties: false` 的
 * `{manifest, dry_run?}`，多送一个键就会被 schema 直接拒绝。
 *
 * 键的粒度是"**这一份 Manifest**"：Manifest 一改就换一把新键（同一个 key 配
 * 不同的 body 会被服务端判成 `10010` 冲突），同一份 Manifest 重复提交才是幂等命中。
 */
import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useParams } from "react-router-dom";

import { useApiClient } from "../api/ApiContext";
import {
  type AgentManifest,
  type RegisterCredential,
  type RegisterResponse,
  type ValidationResult,
  MANIFEST_AGENT_TYPES,
  MANIFEST_AUTH_TYPES,
  MANIFEST_CONTRACT_MODES,
  MANIFEST_RUNTIME_PROTOCOLS,
  MANIFEST_SCHEMA_VERSIONS,
  registerAgent,
  validateManifest,
} from "../api/registration";
import { CopyButton } from "../components/CopyButton";
import { ErrorState } from "../components/Feedback";
import { IdCell } from "../components/IdCell";
import { useI18n } from "../i18n/I18nContext";
import {
  type CapabilityDraft,
  type DependencyDraft,
  type DraftIssue,
  type ManifestDraft,
  INITIAL_DRAFT,
  buildManifest,
} from "./agent-registration/draft";

// ---------------------------------------------------------------------------
// 步骤
// ---------------------------------------------------------------------------

interface WizardStep {
  readonly key: string;
  readonly labelKey: string;
}

const STEPS: readonly WizardStep[] = [
  { key: "basics", labelKey: "register.step.basics" },
  { key: "capabilities", labelKey: "register.step.capabilities" },
  { key: "runtime", labelKey: "register.step.runtime" },
  { key: "auth", labelKey: "register.step.auth" },
  { key: "health", labelKey: "register.step.health" },
  { key: "dependencies", labelKey: "register.step.dependencies" },
  { key: "resources", labelKey: "register.step.resources" },
  { key: "confirm", labelKey: "register.step.confirm" },
];

/**
 * JSON Pointer → 步骤下标。
 *
 * 服务端回的错误带**字段路径**（如 `/agent/name`），点它要能跳到对应表单。
 * 路径的第一段就是 Manifest 的顶层块，映射关系直接来自 §12.1 的步骤划分。
 */
function stepForPath(path: string): number {
  const head = path.split("/")[1] ?? "";
  switch (head) {
    case "schema_version":
    case "agent":
      return 0;
    case "capabilities":
      return 1;
    case "runtime":
      return 2;
    case "auth":
      return 3;
    case "health":
    case "observability":
      return 4;
    case "dependencies":
      return 5;
    case "resources":
    case "project":
      return 6;
    default:
      return 7;
  }
}

/**
 * 生成一把幂等键。
 *
 * `crypto.randomUUID` 在非安全上下文里可能不存在——那就把异常兜住，
 * 退化成时间戳 + 随机数（幂等键只要求"同一份 Manifest 用同一把键"，
 * 不要求密码学强度）。
 */
function newIdempotencyKey(): string {
  try {
    return globalThis.crypto.randomUUID();
  } catch {
    return `reg-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
  }
}

// ---------------------------------------------------------------------------
// 主页面
// ---------------------------------------------------------------------------

export function AgentRegistrationPage(): JSX.Element {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const client = useApiClient();
  const { t } = useI18n();

  const [currentStep, setCurrentStep] = useState(0);
  const [draft, setDraft] = useState<ManifestDraft>(INITIAL_DRAFT);
  const [issues, setIssues] = useState<readonly DraftIssue[]>([]);
  const [idempotencyKey, setIdempotencyKey] = useState(() => newIdempotencyKey());
  /** 注册成功后拿到的资源 id（不含明文凭证）。 */
  const [registered, setRegistered] = useState<RegisterResponse | null>(null);
  /** 刚签发出来的入向凭证明文——**只在这里放一会儿**（CV-29）。 */
  const [issued, setIssued] = useState<RegisterCredential | null>(null);

  /**
   * 改草稿。
   *
   * Manifest 一变就换一把幂等键：同一把键配不同的 body 会被服务端判成
   * `10010` 冲突，而幂等键的用途正是"同一份 body 重复提交只生效一次"。
   */
  const applyDraft = (next: ManifestDraft): void => {
    setDraft(next);
    setIdempotencyKey(newIdempotencyKey());
  };

  const update = (patch: Partial<ManifestDraft>): void => {
    applyDraft({ ...draft, ...patch });
  };

  const validateMutation = useMutation({
    mutationFn: (manifest: AgentManifest) => validateManifest(client, projectId, manifest),
  });

  const registerMutation = useMutation({
    mutationFn: (payload: { manifest: AgentManifest; idempotencyKey: string }) =>
      registerAgent(client, projectId, payload.manifest, payload.idempotencyKey),
    onSuccess: (response) => {
      setRegistered(response);
      // CV-29：明文**只在这里**取一次。平台侧只存哈希，之后任何接口都拿不回来。
      setIssued(response.credential ?? null);
    },
  });

  /** 组装 Manifest；有本地格式问题就**不**发请求（请求体根本组装不出来）。 */
  const assemble = (): AgentManifest | null => {
    const built = buildManifest(draft, projectId);
    setIssues(built.issues);
    if (built.issues.length > 0) {
      return null;
    }
    return built.manifest;
  };

  const runValidate = (): void => {
    const manifest = assemble();
    if (manifest === null) {
      return;
    }
    validateMutation.mutate(manifest);
  };

  const runRegister = (): void => {
    const manifest = assemble();
    if (manifest === null) {
      return;
    }
    registerMutation.mutate({ manifest, idempotencyKey });
  };

  const stepProps: StepProps = { draft, onChange: update, issues };

  return (
    <div className="vs-page">
      <header className="vs-page__header">
        <h1 className="vs-page__title">{t("register.title")}</h1>
        <p className="vs-page__subtitle">{t("register.subtitle")}</p>
        {/* CV-01：跨字段规则由服务端裁决，前端不复刻。 */}
        <p className="vs-page__hint">{t("register.hint.server.rules")}</p>
      </header>

      <nav className="vs-wizard__steps" aria-label={t("register.nav.label")}>
        {STEPS.map((step, index) => (
          <button
            type="button"
            key={step.key}
            className={`vs-wizard__step${index === currentStep ? " vs-wizard__step--active" : ""}`}
            aria-current={index === currentStep ? "step" : undefined}
            onClick={() => {
              setCurrentStep(index);
            }}
          >
            {`${index + 1}. ${t(step.labelKey)}`}
          </button>
        ))}
      </nav>

      <section className="vs-card">
        {currentStep === 0 ? <StepBasics {...stepProps} /> : null}
        {currentStep === 1 ? <StepCapabilities {...stepProps} /> : null}
        {currentStep === 2 ? <StepRuntime {...stepProps} /> : null}
        {currentStep === 3 ? <StepAuth {...stepProps} /> : null}
        {currentStep === 4 ? <StepHealth {...stepProps} /> : null}
        {currentStep === 5 ? <StepDependencies {...stepProps} /> : null}
        {currentStep === 6 ? <StepResources {...stepProps} /> : null}
        {currentStep === 7 ? <StepConfirm {...stepProps} projectId={projectId} /> : null}
      </section>

      <div className="vs-page__toolbar">
        <button
          type="button"
          className="vs-button vs-button--secondary"
          disabled={currentStep === 0}
          onClick={() => {
            setCurrentStep(Math.max(0, currentStep - 1));
          }}
        >
          {t("register.action.prev")}
        </button>
        <button
          type="button"
          className="vs-button vs-button--secondary"
          disabled={currentStep === STEPS.length - 1}
          onClick={() => {
            setCurrentStep(Math.min(STEPS.length - 1, currentStep + 1));
          }}
        >
          {t("register.action.next")}
        </button>
      </div>

      {currentStep === 7 ? (
        <>
          {validateMutation.isError ? (
            <ErrorState
              error={validateMutation.error}
              level="block"
              onRetry={() => {
                validateMutation.reset();
              }}
            />
          ) : null}

          {validateMutation.data !== undefined ? (
            <ValidationPanel
              result={validateMutation.data}
              onJump={(step) => {
                setCurrentStep(step);
              }}
            />
          ) : null}

          {registerMutation.isError ? (
            <ErrorState
              error={registerMutation.error}
              level="block"
              onRetry={() => {
                registerMutation.reset();
              }}
            />
          ) : null}

          {registered !== null ? <RegisterResult response={registered} /> : null}

          {issued !== null ? (
            <section className="vs-card vs-card--issued" role="status">
              <h2 className="vs-card__title">{t("register.issued.title")}</h2>
              <p className="vs-card__description">{t("register.issued.hint")}</p>
              <div className="vs-issued__key">
                <code className="vs-code vs-code--wrap">{issued.key}</code>
                <CopyButton
                  value={issued.key}
                  label={t("register.issued.copy")}
                  copiedLabel={t("common.copied")}
                />
              </div>
              <p className="vs-issued__warning">{t("register.issued.warning")}</p>
              <div className="vs-page__toolbar">
                <button
                  type="button"
                  className="vs-button vs-button--secondary"
                  onClick={() => {
                    // 关掉就把明文从内存里清掉——平台侧再也拿不回来（AS-22）。
                    setIssued(null);
                  }}
                >
                  {t("register.issued.dismiss")}
                </button>
              </div>
            </section>
          ) : null}

          <section className="vs-card">
            <h2 className="vs-card__title">{t("register.action.title")}</h2>
            <p className="vs-card__description">{t("register.action.hint")}</p>
            <div className="vs-page__toolbar">
              <button
                type="button"
                className="vs-button vs-button--secondary"
                disabled={validateMutation.isPending}
                onClick={() => {
                  runValidate();
                }}
              >
                {t("register.action.validate")}
              </button>
              <button
                type="button"
                className="vs-button vs-button--primary"
                disabled={registerMutation.isPending}
                onClick={() => {
                  runRegister();
                }}
              >
                {t("register.action.submit")}
              </button>
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 步骤组件
// ---------------------------------------------------------------------------

interface StepProps {
  readonly draft: ManifestDraft;
  readonly onChange: (patch: Partial<ManifestDraft>) => void;
  readonly issues: readonly DraftIssue[];
}

/** 取出某个表单项的本地格式问题文案。 */
function useIssueText(issues: readonly DraftIssue[]): (field: string) => string | undefined {
  const { t } = useI18n();
  return (field: string): string | undefined => {
    const found = issues.find((issue) => issue.field === field);
    return found === undefined ? undefined : t(found.messageKey);
  };
}

function StepBasics({ draft, onChange }: StepProps): JSX.Element {
  const { t } = useI18n();

  return (
    <>
      <h2 className="vs-card__title">{t("register.step.basics")}</h2>
      <p className="vs-card__description">{t("register.step.basics.hint")}</p>
      <div className="vs-field-grid">
        <SelectField
          id="register-schema-version"
          label={t("register.field.schema.version")}
          hint={t("register.field.schema.version.hint")}
          value={draft.schemaVersion}
          options={MANIFEST_SCHEMA_VERSIONS.map((value) => ({
            value,
            label: t.enum("manifest.schema.version", value),
          }))}
          onChange={(value) => {
            onChange({ schemaVersion: value });
          }}
        />
        <TextField
          id="register-agent-name"
          label={t("register.field.agent.name")}
          value={draft.agentName}
          onChange={(value) => {
            onChange({ agentName: value });
          }}
        />
        <TextField
          id="register-agent-display-name"
          label={t("register.field.agent.display.name")}
          value={draft.agentDisplayName}
          onChange={(value) => {
            onChange({ agentDisplayName: value });
          }}
        />
        <SelectField
          id="register-agent-type"
          label={t("register.field.agent.type")}
          value={draft.agentType}
          options={MANIFEST_AGENT_TYPES.map((value) => ({
            value,
            label: t.enum("type", value),
          }))}
          onChange={(value) => {
            onChange({ agentType: value });
          }}
        />
        <TextField
          id="register-agent-version"
          label={t("register.field.agent.version")}
          value={draft.agentVersion}
          onChange={(value) => {
            onChange({ agentVersion: value });
          }}
        />
        <TextField
          id="register-agent-vendor"
          label={t("register.field.agent.vendor")}
          value={draft.agentVendor}
          onChange={(value) => {
            onChange({ agentVendor: value });
          }}
        />
        <TextField
          id="register-agent-owner-team"
          label={t("register.field.agent.owner.team")}
          value={draft.agentOwnerTeam}
          onChange={(value) => {
            onChange({ agentOwnerTeam: value });
          }}
        />
        <TextField
          id="register-agent-tags"
          label={t("register.field.agent.tags")}
          hint={t("register.field.agent.tags.hint")}
          value={draft.agentTags}
          onChange={(value) => {
            onChange({ agentTags: value });
          }}
        />
        <TextAreaField
          id="register-agent-description"
          label={t("register.field.agent.description")}
          value={draft.agentDescription}
          onChange={(value) => {
            onChange({ agentDescription: value });
          }}
        />
        <TextField
          id="register-deprecate-after"
          label={t("register.field.lifecycle.deprecate.after")}
          type="date"
          value={draft.deprecateAfter}
          onChange={(value) => {
            onChange({ deprecateAfter: value });
          }}
        />
        <TextField
          id="register-retire-after"
          label={t("register.field.lifecycle.retire.after")}
          type="date"
          value={draft.retireAfter}
          onChange={(value) => {
            onChange({ retireAfter: value });
          }}
        />
      </div>
    </>
  );
}

function StepCapabilities({ draft, onChange, issues }: StepProps): JSX.Element {
  const { t } = useI18n();
  const issueText = useIssueText(issues);

  const replace = (index: number, next: CapabilityDraft): void => {
    onChange({
      capabilities: draft.capabilities.map((item, i) => (i === index ? next : item)),
    });
  };

  return (
    <>
      <h2 className="vs-card__title">{t("register.step.capabilities")}</h2>
      <p className="vs-card__description">{t("register.step.capabilities.hint")}</p>

      {draft.capabilities.length === 0 ? (
        <p className="vs-muted">{t("register.capability.empty")}</p>
      ) : null}

      {draft.capabilities.map((capability, index) => (
        <fieldset className="vs-wizard__item" key={`capability-${index}`}>
          <legend className="vs-wizard__item-title">
            {t("register.capability.item.title", { index: index + 1 })}
          </legend>
          <div className="vs-field-grid">
            <TextField
              id={`register-capability-${index}-name`}
              label={t("register.capability.name")}
              value={capability.name}
              onChange={(value) => {
                replace(index, { ...capability, name: value });
              }}
            />
            <TextField
              id={`register-capability-${index}-tags`}
              label={t("register.capability.tags")}
              hint={t("register.field.agent.tags.hint")}
              value={capability.tags}
              onChange={(value) => {
                replace(index, { ...capability, tags: value });
              }}
            />
            <TextAreaField
              id={`register-capability-${index}-description`}
              label={t("register.capability.description")}
              value={capability.description}
              onChange={(value) => {
                replace(index, { ...capability, description: value });
              }}
            />
            <TextAreaField
              id={`register-capability-${index}-input-schema`}
              label={t("register.capability.input.schema")}
              error={issueText(`capabilities.${index}.inputSchema`)}
              value={capability.inputSchema}
              onChange={(value) => {
                replace(index, { ...capability, inputSchema: value });
              }}
            />
            <TextAreaField
              id={`register-capability-${index}-output-schema`}
              label={t("register.capability.output.schema")}
              error={issueText(`capabilities.${index}.outputSchema`)}
              value={capability.outputSchema}
              onChange={(value) => {
                replace(index, { ...capability, outputSchema: value });
              }}
            />
            <CheckboxField
              id={`register-capability-${index}-supports-stream`}
              label={t("register.capability.supports.stream")}
              checked={capability.supportsStream}
              onChange={(value) => {
                replace(index, { ...capability, supportsStream: value });
              }}
            />
            <CheckboxField
              id={`register-capability-${index}-supports-async`}
              label={t("register.capability.supports.async")}
              checked={capability.supportsAsync}
              onChange={(value) => {
                replace(index, { ...capability, supportsAsync: value });
              }}
            />
            <CheckboxField
              id={`register-capability-${index}-dangerous`}
              label={t("register.capability.dangerous")}
              hint={t("register.capability.dangerous.hint")}
              checked={capability.dangerous}
              onChange={(value) => {
                replace(index, { ...capability, dangerous: value });
              }}
            />
          </div>
          {capability.dangerous ? (
            // CV-12：dangerous 是安全信号，徽章与提示**不得**被隐藏。
            <p className="vs-notice vs-notice--warning">
              {t("register.capability.dangerous.warning")}
            </p>
          ) : null}
          <div className="vs-page__toolbar">
            <button
              type="button"
              className="vs-button vs-button--danger"
              onClick={() => {
                onChange({
                  capabilities: draft.capabilities.filter((_item, i) => i !== index),
                });
              }}
            >
              {t("register.capability.remove")}
            </button>
          </div>
        </fieldset>
      ))}

      <div className="vs-page__toolbar">
        <button
          type="button"
          className="vs-button vs-button--secondary"
          onClick={() => {
            onChange({
              capabilities: [
                ...draft.capabilities,
                {
                  name: "",
                  description: "",
                  inputSchema: '{"type": "object"}',
                  outputSchema: '{"type": "object"}',
                  supportsStream: false,
                  supportsAsync: false,
                  dangerous: false,
                  tags: "",
                },
              ],
            });
          }}
        >
          {t("register.capability.add")}
        </button>
      </div>
    </>
  );
}

function StepRuntime({ draft, onChange, issues }: StepProps): JSX.Element {
  const { t } = useI18n();
  const issueText = useIssueText(issues);

  return (
    <>
      <h2 className="vs-card__title">{t("register.step.runtime")}</h2>
      <p className="vs-card__description">{t("register.step.runtime.hint")}</p>
      <div className="vs-field-grid">
        <SelectField
          id="register-runtime-protocol"
          label={t("register.field.runtime.protocol")}
          value={draft.runtimeProtocol}
          options={MANIFEST_RUNTIME_PROTOCOLS.map((value) => ({
            value,
            label: t.enum("runtime.protocol", value),
          }))}
          onChange={(value) => {
            onChange({ runtimeProtocol: value });
          }}
        />
        <SelectField
          id="register-contract-mode"
          label={t("register.field.runtime.contract.mode")}
          hint={t("register.field.runtime.contract.mode.hint")}
          value={draft.contractMode}
          options={MANIFEST_CONTRACT_MODES.map((value) => ({
            value,
            label: t.enum("contract_mode", value),
          }))}
          onChange={(value) => {
            onChange({ contractMode: value });
          }}
        />
        <TextField
          id="register-runtime-adapter"
          label={t("register.field.runtime.adapter")}
          hint={t("register.field.runtime.adapter.hint")}
          value={draft.adapter}
          onChange={(value) => {
            onChange({ adapter: value });
          }}
        />
        <TextAreaField
          id="register-runtime-adapter-config"
          label={t("register.field.runtime.adapter.config")}
          error={issueText("runtime.adapterConfig")}
          value={draft.adapterConfig}
          onChange={(value) => {
            onChange({ adapterConfig: value });
          }}
        />
        <TextField
          id="register-runtime-base-url"
          label={t("register.field.runtime.base.url")}
          value={draft.baseUrl}
          onChange={(value) => {
            onChange({ baseUrl: value });
          }}
        />
        <TextField
          id="register-runtime-invoke-path"
          label={t("register.field.runtime.invoke.path")}
          value={draft.invokePath}
          onChange={(value) => {
            onChange({ invokePath: value });
          }}
        />
        <TextField
          id="register-runtime-health-path"
          label={t("register.field.runtime.health.path")}
          value={draft.healthPath}
          onChange={(value) => {
            onChange({ healthPath: value });
          }}
        />
        <TextField
          id="register-runtime-timeout-ms"
          label={t("register.field.runtime.timeout.ms")}
          error={issueText("runtime.timeoutMs")}
          value={draft.timeoutMs}
          onChange={(value) => {
            onChange({ timeoutMs: value });
          }}
        />
        <TextField
          id="register-runtime-max-payload-bytes"
          label={t("register.field.runtime.max.payload.bytes")}
          error={issueText("runtime.maxPayloadBytes")}
          value={draft.runtimeMaxPayloadBytes}
          onChange={(value) => {
            onChange({ runtimeMaxPayloadBytes: value });
          }}
        />
        <CheckboxField
          id="register-runtime-streaming"
          label={t("register.field.runtime.streaming")}
          hint={t("register.field.runtime.streaming.hint")}
          checked={draft.streaming}
          onChange={(value) => {
            onChange({ streaming: value });
          }}
        />
        <CheckboxField
          id="register-runtime-async-task"
          label={t("register.field.runtime.async.task")}
          hint={t("register.field.runtime.async.task.hint")}
          checked={draft.asyncTask}
          onChange={(value) => {
            onChange({ asyncTask: value });
          }}
        />
      </div>
    </>
  );
}

function StepAuth({ draft, onChange }: StepProps): JSX.Element {
  const { t } = useI18n();

  return (
    <>
      <h2 className="vs-card__title">{t("register.step.auth")}</h2>
      <p className="vs-card__description">{t("register.step.auth.hint")}</p>
      <div className="vs-field-grid">
        <SelectField
          id="register-auth-type"
          label={t("register.field.auth.type")}
          value={draft.authType}
          options={MANIFEST_AUTH_TYPES.map((value) => ({
            value,
            label: t.enum("auth.type", value),
          }))}
          onChange={(value) => {
            onChange({ authType: value });
          }}
        />

        {draft.authType === "api_key" ? (
          <TextField
            id="register-auth-header"
            label={t("register.field.auth.header")}
            hint={t("register.field.auth.header.hint")}
            value={draft.authHeader}
            onChange={(value) => {
              onChange({ authHeader: value });
            }}
          />
        ) : null}

        {draft.authType === "oauth2" ? (
          <>
            <TextField
              id="register-auth-token-url"
              label={t("register.field.auth.token.url")}
              value={draft.authTokenUrl}
              onChange={(value) => {
                onChange({ authTokenUrl: value });
              }}
            />
            <TextField
              id="register-auth-scopes"
              label={t("register.field.auth.scopes")}
              hint={t("register.field.agent.tags.hint")}
              value={draft.authScopes}
              onChange={(value) => {
                onChange({ authScopes: value });
              }}
            />
          </>
        ) : null}

        {draft.authType === "mtls" ? (
          <TextField
            id="register-auth-ca-ref"
            label={t("register.field.auth.ca.ref")}
            value={draft.authCaRef}
            onChange={(value) => {
              onChange({ authCaRef: value });
            }}
          />
        ) : null}

        {draft.authType === "none" ? (
          <p className="vs-muted">{t("register.field.auth.none.hint")}</p>
        ) : null}

        {draft.authType !== "none" ? (
          <TextField
            id="register-auth-secret-ref"
            label={t("register.field.auth.secret.ref")}
            hint={t("register.field.auth.secret.ref.hint")}
            value={draft.authSecretRef}
            onChange={(value) => {
              onChange({ authSecretRef: value });
            }}
          />
        ) : null}
      </div>
    </>
  );
}

function StepHealth({ draft, onChange, issues }: StepProps): JSX.Element {
  const { t } = useI18n();
  const issueText = useIssueText(issues);

  return (
    <>
      <h2 className="vs-card__title">{t("register.step.health")}</h2>
      <p className="vs-card__description">{t("register.step.health.hint")}</p>
      <div className="vs-field-grid">
        <TextField
          id="register-heartbeat-interval-sec"
          label={t("register.field.health.heartbeat.interval.sec")}
          error={issueText("health.heartbeatIntervalSec")}
          value={draft.heartbeatIntervalSec}
          onChange={(value) => {
            onChange({ heartbeatIntervalSec: value });
          }}
        />
        <TextField
          id="register-offline-timeout-sec"
          label={t("register.field.health.offline.timeout.sec")}
          hint={t("register.field.health.offline.timeout.sec.hint")}
          error={issueText("health.offlineTimeoutSec")}
          value={draft.offlineTimeoutSec}
          onChange={(value) => {
            onChange({ offlineTimeoutSec: value });
          }}
        />
        <CheckboxField
          id="register-log-report"
          label={t("register.field.observability.log.report")}
          checked={draft.logReport}
          onChange={(value) => {
            onChange({ logReport: value });
          }}
        />
        <CheckboxField
          id="register-metrics-report"
          label={t("register.field.observability.metrics.report")}
          checked={draft.metricsReport}
          onChange={(value) => {
            onChange({ metricsReport: value });
          }}
        />
        <CheckboxField
          id="register-trace-propagation"
          label={t("register.field.observability.trace.propagation")}
          checked={draft.tracePropagation}
          onChange={(value) => {
            onChange({ tracePropagation: value });
          }}
        />
        <TextField
          id="register-otel-endpoint"
          label={t("register.field.observability.otel.endpoint")}
          value={draft.otelEndpoint}
          onChange={(value) => {
            onChange({ otelEndpoint: value });
          }}
        />
      </div>
    </>
  );
}

function StepDependencies({ draft, onChange }: StepProps): JSX.Element {
  const { t } = useI18n();

  const replace = (index: number, next: DependencyDraft): void => {
    onChange({
      dependencies: draft.dependencies.map((item, i) => (i === index ? next : item)),
    });
  };

  return (
    <>
      <h2 className="vs-card__title">{t("register.step.dependencies")}</h2>
      <p className="vs-card__description">{t("register.step.dependencies.hint")}</p>

      {draft.dependencies.length === 0 ? (
        <p className="vs-muted">{t("register.dependency.empty")}</p>
      ) : null}

      {draft.dependencies.map((dependency, index) => (
        <fieldset className="vs-wizard__item" key={`dependency-${index}`}>
          <legend className="vs-wizard__item-title">
            {t("register.dependency.item.title", { index: index + 1 })}
          </legend>
          <div className="vs-field-grid">
            <TextField
              id={`register-dependency-${index}-agent-name`}
              label={t("register.dependency.agent.name")}
              value={dependency.agentName}
              onChange={(value) => {
                replace(index, { ...dependency, agentName: value });
              }}
            />
            <TextField
              id={`register-dependency-${index}-capability`}
              label={t("register.dependency.capability")}
              value={dependency.capability}
              onChange={(value) => {
                replace(index, { ...dependency, capability: value });
              }}
            />
            <CheckboxField
              id={`register-dependency-${index}-optional`}
              label={t("register.dependency.optional")}
              checked={dependency.optional}
              onChange={(value) => {
                replace(index, { ...dependency, optional: value });
              }}
            />
          </div>
          <div className="vs-page__toolbar">
            <button
              type="button"
              className="vs-button vs-button--danger"
              onClick={() => {
                onChange({
                  dependencies: draft.dependencies.filter((_item, i) => i !== index),
                });
              }}
            >
              {t("register.dependency.remove")}
            </button>
          </div>
        </fieldset>
      ))}

      <div className="vs-page__toolbar">
        <button
          type="button"
          className="vs-button vs-button--secondary"
          onClick={() => {
            onChange({
              dependencies: [
                ...draft.dependencies,
                { agentName: "", capability: "", optional: false },
              ],
            });
          }}
        >
          {t("register.dependency.add")}
        </button>
      </div>
    </>
  );
}

function StepResources({ draft, onChange, issues }: StepProps): JSX.Element {
  const { t } = useI18n();
  const issueText = useIssueText(issues);

  return (
    <>
      <h2 className="vs-card__title">{t("register.step.resources")}</h2>
      <p className="vs-card__description">{t("register.step.resources.hint")}</p>
      <div className="vs-field-grid">
        <TextField
          id="register-max-concurrency"
          label={t("register.field.resources.max.concurrency")}
          error={issueText("resources.maxConcurrency")}
          value={draft.maxConcurrency}
          onChange={(value) => {
            onChange({ maxConcurrency: value });
          }}
        />
        <TextField
          id="register-rate-limit-qps"
          label={t("register.field.resources.rate.limit.qps")}
          error={issueText("resources.rateLimitQps")}
          value={draft.rateLimitQps}
          onChange={(value) => {
            onChange({ rateLimitQps: value });
          }}
        />
        <TextField
          id="register-resource-max-payload-bytes"
          label={t("register.field.resources.max.payload.bytes")}
          error={issueText("resources.maxPayloadBytes")}
          value={draft.resourceMaxPayloadBytes}
          onChange={(value) => {
            onChange({ resourceMaxPayloadBytes: value });
          }}
        />
        <TextAreaField
          id="register-capability-max-concurrency"
          label={t("register.field.resources.capability.max.concurrency")}
          error={issueText("resources.capabilityMaxConcurrency")}
          value={draft.capabilityMaxConcurrency}
          onChange={(value) => {
            onChange({ capabilityMaxConcurrency: value });
          }}
        />
        <TextField
          id="register-environment"
          label={t("register.field.project.environment")}
          hint={t("register.field.project.environment.hint")}
          value={draft.environment}
          onChange={(value) => {
            onChange({ environment: value });
          }}
        />
      </div>
    </>
  );
}

/**
 * 确认与提交：Manifest 预览 + 本地格式问题。
 *
 * 本地问题（JSON 语法 / 整数格式）**必须**在这一步显式列出——
 * 用户点「校验」时如果请求体组装不出来，错误就在对应输入框下面；
 * 但用户此刻停在最后一步，看不到那些输入框，所以这里再列一遍。
 */
function StepConfirm({ draft, projectId, issues }: StepProps & { projectId: string }): JSX.Element {
  const { t } = useI18n();
  const built = buildManifest(draft, projectId);

  return (
    <>
      <h2 className="vs-card__title">{t("register.step.confirm")}</h2>
      <p className="vs-card__description">{t("register.step.confirm.hint")}</p>
      {issues.length > 0 ? (
        <div className="vs-notice vs-notice--warning">
          <p className="vs-card__description">{t("register.validation.invalid")}</p>
          <ul>
            {issues.map((issue) => (
              <li key={`${issue.field}-${issue.messageKey}`}>
                <code className="vs-code">{issue.field}</code> — {t(issue.messageKey)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <pre className="vs-wizard__manifest">{JSON.stringify(built.manifest, null, 2)}</pre>
    </>
  );
}

// ---------------------------------------------------------------------------
// 校验结论
// ---------------------------------------------------------------------------

/**
 * 校验结论。
 *
 * **CV-41**：错误**逐条**呈现——一次注册可能同时违反多条规则，
 * 只显示第一条会让人以为"就这一个毛病"。默认展开状态是第 1 条展开、
 * 其余折叠。
 */
function ValidationPanel({
  result,
  onJump,
}: {
  result: ValidationResult;
  onJump: (step: number) => void;
}): JSX.Element {
  const { t } = useI18n();
  const errors = result.errors ?? [];

  if (result.valid) {
    return (
      <section className="vs-card">
        <h2 className="vs-card__title">{t("register.validation.valid")}</h2>
        <p className="vs-card__description">{t("register.validation.valid.hint")}</p>
      </section>
    );
  }

  return (
    <section className="vs-card">
      <h2 className="vs-card__title">{t("register.validation.invalid")}</h2>
      <p className="vs-card__description">
        {t("register.validation.errors.count", { count: errors.length })}
      </p>
      {errors.length === 0 ? (
        <p className="vs-muted">{t("register.validation.no.detail")}</p>
      ) : (
        <ul className="vs-wizard__errors">
          {errors.map((error, index) => (
            <li className="vs-wizard__error" key={`${error.path}-${index}`}>
              <div className="vs-wizard__error-head">
                <button
                  type="button"
                  className="vs-link vs-wizard__error-path"
                  onClick={() => {
                    onJump(stepForPath(error.path));
                  }}
                >
                  <code className="vs-code">{error.path}</code>
                </button>
                <span className="vs-code">{error.keyword}</span>
              </div>
              <details className="vs-wizard__error-detail" open={index === 0}>
                <summary>{t("register.validation.error.details")}</summary>
                <p className="vs-wizard__error-message">{error.message}</p>
                <p className="vs-wizard__error-code">
                  {t("register.validation.error.code")}: {error.code}
                </p>
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** 注册成功的资源 id。 */
function RegisterResult({ response }: { response: RegisterResponse }): JSX.Element {
  const { t } = useI18n();

  return (
    <section className="vs-card">
      <h2 className="vs-card__title">{t("register.result.title")}</h2>
      {response.idempotent === true ? (
        <p className="vs-notice">{t("register.result.idempotent")}</p>
      ) : null}
      <div className="vs-field-grid">
        <div className="vs-field-row">
          <span className="vs-field-row__label">{t("register.result.agent.id")}</span>
          <span className="vs-field-row__value">
            <IdCell value={response.agent_id} />
          </span>
        </div>
        <div className="vs-field-row">
          <span className="vs-field-row__label">{t("register.result.version.id")}</span>
          <span className="vs-field-row__value">
            <IdCell value={response.version_id} />
          </span>
        </div>
        <div className="vs-field-row">
          <span className="vs-field-row__label">{t("register.result.deployment.id")}</span>
          <span className="vs-field-row__value">
            <IdCell value={response.deployment_id} />
          </span>
        </div>
        <div className="vs-field-row">
          <span className="vs-field-row__label">{t("register.result.instance.id")}</span>
          <span className="vs-field-row__value">
            <IdCell value={response.instance_id} />
          </span>
        </div>
        <div className="vs-field-row">
          <span className="vs-field-row__label">{t("register.result.environment.id")}</span>
          <span className="vs-field-row__value">
            <IdCell value={response.environment_id} />
          </span>
        </div>
        <div className="vs-field-row">
          <span className="vs-field-row__label">{t("register.result.status")}</span>
          <span className="vs-field-row__value">
            <span className={`vs-badge vs-badge--register-${response.status}`}>
              {t.enum("register.status", response.status)}
            </span>
          </span>
        </div>
        {response.credential !== undefined ? (
          <div className="vs-field-row">
            <span className="vs-field-row__label">{t("register.result.credential.type")}</span>
            <span className="vs-field-row__value">
              <span
                className={`vs-badge vs-badge--register-credential-${response.credential.type}`}
              >
                {t.enum("register.credential.type", response.credential.type)}
              </span>
            </span>
          </div>
        ) : null}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 表单控件
// ---------------------------------------------------------------------------

interface FieldShellProps {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly error?: string;
  readonly children: ReactNode;
}

function FieldShell({ id, label, hint, error, children }: FieldShellProps): JSX.Element {
  return (
    <div className="vs-field">
      <label className="vs-field__label" htmlFor={id}>
        {label}
      </label>
      {children}
      {hint !== undefined ? <span className="vs-field__label">{hint}</span> : null}
      {error !== undefined ? (
        <p className="vs-field__error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function TextField({
  id,
  label,
  hint,
  error,
  value,
  onChange,
  type = "text",
}: {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly error?: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly type?: string;
}): JSX.Element {
  return (
    <FieldShell id={id} label={label} hint={hint} error={error}>
      <input
        id={id}
        className="vs-input"
        type={type}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </FieldShell>
  );
}

function TextAreaField({
  id,
  label,
  hint,
  error,
  value,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly error?: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}): JSX.Element {
  return (
    <FieldShell id={id} label={label} hint={hint} error={error}>
      <textarea
        id={id}
        className="vs-input vs-input--textarea"
        rows={4}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </FieldShell>
  );
}

function SelectField({
  id,
  label,
  hint,
  error,
  value,
  options,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly error?: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly onChange: (value: string) => void;
}): JSX.Element {
  return (
    <FieldShell id={id} label={label} hint={hint} error={error}>
      <select
        id={id}
        className="vs-select"
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        {options.map((option) => (
          <option value={option.value} key={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </FieldShell>
  );
}

function CheckboxField({
  id,
  label,
  hint,
  checked,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}): JSX.Element {
  return (
    <div className="vs-field">
      <label className="vs-checkbox" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          checked={checked}
          onChange={(event) => {
            onChange(event.target.checked);
          }}
        />
        {label}
      </label>
      {hint !== undefined ? <span className="vs-field__label">{hint}</span> : null}
    </div>
  );
}
