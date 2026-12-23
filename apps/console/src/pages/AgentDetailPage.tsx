/**
 * V-03 智能体详情页。
 *
 * 真源：`docs/platform/console-views.md` §5（详情页 6 个 Tab 的字段契约）。
 *
 * ## 结构约定
 *
 * - 6 个 Tab **共享同一份 `AgentDetail`**（主端点只请求一次，切换 Tab 不重拉）。
 * - 需要**独立端点**的 Tab（凭证）按需请求；写操作成功后**重新拉数据**
 *   （CV-10，**禁止乐观更新**）。
 * - 权重分布需要"同智能体 + 同环境"的**多条部署行**，主端点只给一条，
 *   所以它来自项目列表端点（CV-32：分布是前端聚合）。
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";

import { ERROR_CODES } from "@agentvisor/protocol";

import { getAgent, listAgents, type AgentDetail, type AgentSummary } from "../api/agents";
import { ApiError } from "../api/envelope";
import { useApiClient } from "../api/ApiContext";
import {
  createCredential,
  listCredentials,
  revokeCredential,
  rotateCredential,
  type Credential,
  type CredentialDirection,
  type CredentialType,
} from "../api/credentials";
import { deprecateVersion } from "../api/versions";
import { updateDeployment } from "../api/agents";
import { CapabilitiesTab } from "../components/agent/detail/CapabilitiesTab";
import { ConfigTab } from "../components/agent/detail/ConfigTab";
import { CredentialsTab } from "../components/agent/detail/CredentialsTab";
import { DependenciesTab } from "../components/agent/detail/DependenciesTab";
import { OverviewTab } from "../components/agent/detail/OverviewTab";
import { VersionsTab } from "../components/agent/detail/VersionsTab";
import { EmptyState, ErrorState, SkeletonRows } from "../components/Feedback";
import { Modal } from "../components/Modal";
import { Tabs, type TabItem } from "../components/Tabs";
import { DEFAULT_PROJECT_ID } from "../config/env";
import { formatAgentName } from "../format/format";
import { useI18n } from "../i18n/I18nContext";

/** 分布聚合要用的部署行上限（服务端 `page_size` 上限 200）。 */
const DISTRIBUTION_PAGE_SIZE = 200;

export function AgentDetailPage(): JSX.Element {
  const { t } = useI18n();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const { projectId = DEFAULT_PROJECT_ID, agentId = "" } = useParams<{
    projectId: string;
    agentId: string;
  }>();
  const [activeTab, setActiveTab] = useState<string>("overview");
  /** 一次性明文（CV-15）：只在内存里，关闭即消失，不进缓存。 */
  const [plaintext, setPlaintext] = useState<string | null>(null);

  const detailQuery = useQuery({
    queryKey: ["agent", projectId, agentId],
    queryFn: ({ signal }): Promise<AgentDetail> => getAgent(client, projectId, agentId, signal),
  });

  const credentialsQuery = useQuery({
    queryKey: ["agent-credentials", projectId, agentId],
    queryFn: async ({ signal }): Promise<{ items: readonly Credential[] }> =>
      listCredentials(client, projectId, agentId, { page: 1, page_size: 20 }, signal),
    enabled: activeTab === "credentials",
  });

  const deploymentsQuery = useQuery({
    queryKey: ["agents", projectId, { page: 1, page_size: DISTRIBUTION_PAGE_SIZE }],
    queryFn: async ({ signal }): Promise<{ items: readonly AgentSummary[] }> =>
      listAgents(client, projectId, { page: 1, page_size: DISTRIBUTION_PAGE_SIZE }, signal),
    enabled: activeTab === "versions",
  });

  const invalidateDetail = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ["agent", projectId, agentId] });
    await queryClient.invalidateQueries({ queryKey: ["agent-credentials", projectId, agentId] });
    await queryClient.invalidateQueries({ queryKey: ["agents", projectId] });
  };

  const rotateMutation = useMutation({
    mutationFn: async (credentialId: string) =>
      rotateCredential(client, projectId, agentId, credentialId),
    onSuccess: async (result) => {
      // 明文只在这一次回调里出现；随后立刻清掉 mutation 的缓存副本。
      setPlaintext(result.key ?? "");
      rotateMutation.reset();
      await invalidateDetail();
    },
  });

  const revokeMutation = useMutation({
    mutationFn: async (credentialId: string) =>
      revokeCredential(client, projectId, agentId, credentialId),
    onSuccess: invalidateDetail,
  });

  const createMutation = useMutation({
    mutationFn: async (input: {
      direction: CredentialDirection;
      type: CredentialType;
      secret_ref?: string;
      header?: string;
    }) => createCredential(client, projectId, agentId, input),
    onSuccess: async (result) => {
      setPlaintext(result.key ?? "");
      createMutation.reset();
      await invalidateDetail();
    },
  });

  const deprecateMutation = useMutation({
    mutationFn: async (versionId: string) =>
      deprecateVersion(client, projectId, agentId, versionId),
    onSuccess: invalidateDetail,
  });

  const deploymentMutation = useMutation({
    mutationFn: async (input: {
      weight: number;
      display_name_override: string;
      config: Record<string, unknown> | undefined;
    }) => {
      if (detailQuery.data?.deployment_id === undefined) {
        throw new Error("该智能体当前没有部署，无法更新部署参数");
      }
      return updateDeployment(client, projectId, agentId, detailQuery.data.deployment_id, {
        weight: input.weight,
        ...(input.display_name_override === ""
          ? {}
          : { display_name_override: input.display_name_override }),
        ...(input.config === undefined ? {} : { config: input.config }),
      });
    },
    onSuccess: invalidateDetail,
  });

  const tabs: readonly TabItem[] = [
    { id: "overview", label: t("agent.detail.tab.overview") },
    { id: "capabilities", label: t("agent.detail.tab.capabilities") },
    { id: "versions", label: t("agent.detail.tab.versions") },
    { id: "config", label: t("agent.detail.tab.config") },
    { id: "credentials", label: t("agent.detail.tab.credentials") },
    { id: "dependencies", label: t("agent.detail.tab.dependencies") },
  ];

  if (detailQuery.isPending) {
    return (
      <main className="vs-page">
        <SkeletonRows rows={6} columns={3} />
      </main>
    );
  }

  if (detailQuery.isError) {
    return (
      <main className="vs-page">
        <DetailError
          error={detailQuery.error}
          onRetry={() => {
            void detailQuery.refetch();
          }}
        />
      </main>
    );
  }

  const detail = detailQuery.data;

  return (
    <main className="vs-page">
      <header className="vs-page__header">
        <Link className="vs-link" to={`/projects/${projectId}/agents`}>
          ← {t("nav.agents")}
        </Link>
        <h1 className="vs-page__title">{formatAgentName(detail.display_name, detail.name)}</h1>
        <p className="vs-page__subtitle">{t("agent.detail.subtitle")}</p>
      </header>

      <Tabs items={tabs} activeId={activeTab} onChange={setActiveTab}>
        {activeTab === "overview" ? <OverviewTab detail={detail} onOpenTab={setActiveTab} /> : null}
        {activeTab === "capabilities" ? (
          <CapabilitiesTab capabilities={detail.capabilities} />
        ) : null}
        {activeTab === "versions" ? (
          <VersionsTab
            detail={detail}
            deployments={deploymentsQuery.data?.items ?? []}
            error={deprecateMutation.isError ? deprecateMutation.error : undefined}
            saving={deprecateMutation.isPending || deploymentMutation.isPending}
            onDeprecate={(versionId) => {
              deprecateMutation.mutate(versionId);
            }}
            onSaveDeployment={(input) => {
              deploymentMutation.mutate(input);
            }}
          />
        ) : null}
        {activeTab === "config" ? <ConfigTab /> : null}
        {activeTab === "credentials" ? (
          <CredentialsTab
            credentials={credentialsQuery.data?.items}
            error={credentialsQuery.isError ? credentialsQuery.error : undefined}
            mutationError={
              rotateMutation.isError
                ? rotateMutation.error
                : revokeMutation.isError
                  ? revokeMutation.error
                  : createMutation.isError
                    ? createMutation.error
                    : undefined
            }
            busy={rotateMutation.isPending || revokeMutation.isPending || createMutation.isPending}
            onRotate={(credentialId) => {
              rotateMutation.mutate(credentialId);
            }}
            onRevoke={(credentialId) => {
              revokeMutation.mutate(credentialId);
            }}
            onCreate={(input) => {
              createMutation.mutate(input);
            }}
          />
        ) : null}
        {activeTab === "dependencies" ? (
          <DependenciesTab dependencies={detail.dependencies} projectId={projectId} />
        ) : null}
      </Tabs>

      {plaintext === null ? null : (
        <Modal
          title={t("agent.credential.plaintext.title")}
          onClose={() => {
            setPlaintext(null);
          }}
        >
          <p className="vs-error__hint">{t("agent.credential.plaintext.warning")}</p>
          <pre className="vs-code">{plaintext}</pre>
        </Modal>
      )}
    </main>
  );
}

/**
 * 详情页的错误面。
 *
 * 403 / 404 进入**空态**（不泄露资源名），其余走页面级错误态。
 * 两者都展示 `trace_id`——CV-04 要求**任何**错误态都能报障定位。
 */
function DetailError({ error, onRetry }: { error: unknown; onRetry: () => void }): JSX.Element {
  const { t } = useI18n();
  const traceId = error instanceof ApiError ? error.traceId : "";
  const code = error instanceof ApiError ? error.code : 0;

  if (code === ERROR_CODES.AGENT_NOT_FOUND || code === ERROR_CODES.NOT_FOUND) {
    return (
      <div>
        <EmptyState title={t("error.not.found")} />
        {traceId === "" ? null : (
          <p className="vs-error__trace">
            <span className="vs-error__trace-label">{t("common.trace.id")}:</span>
            <code>{traceId}</code>
          </p>
        )}
      </div>
    );
  }

  if (code === ERROR_CODES.ROLE_FORBIDDEN || code === ERROR_CODES.PROJECT_FORBIDDEN) {
    return (
      <div>
        <EmptyState title={t("error.forbidden")} description={t("error.forbidden.hint")} />
        {traceId === "" ? null : (
          <p className="vs-error__trace">
            <span className="vs-error__trace-label">{t("common.trace.id")}:</span>
            <code>{traceId}</code>
          </p>
        )}
      </div>
    );
  }

  return <ErrorState error={error} level="page" onRetry={onRetry} />;
}
