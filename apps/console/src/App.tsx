/**
 * 控制台入口：provider 栈 + 路由表。
 *
 * ## provider 顺序（有依赖，不能换）
 *
 * ```
 * QueryClientProvider   查询缓存
 *   └ I18nProvider      文案
 *     └ AuthProvider    令牌（登录 / 续期 / 失效）
 *       └ ApiProvider   API 客户端（要读令牌、要回调认证失效）
 *         └ BrowserRouter
 * ```
 *
 * `ApiProvider` 必须在 `AuthProvider` **之内**：客户端要读 access token，
 * 并在服务端说"未认证"时回调会话层跳登录（AS-13）。
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useMemo, useRef } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";

import { ApiProvider } from "./api/ApiContext";
import { ApiClient } from "./api/client";
import { useAuth, AuthProvider } from "./auth/AuthContext";
import { Shell } from "./components/Shell";
import { DEFAULT_PROJECT_ID } from "./config/env";
import { I18nProvider } from "./i18n/I18nContext";
import { AgentListPage } from "./pages/AgentListPage";
import { AgentDetailPage } from "./pages/AgentDetailPage";
import { AgentRegistrationPage } from "./pages/AgentRegistrationPage";
import { AlertListPage } from "./pages/AlertListPage";
import { AlertRuleListPage } from "./pages/AlertRuleListPage";
import { AuditEventListPage } from "./pages/AuditEventListPage";
import { BootstrapCredentialListPage } from "./pages/BootstrapCredentialListPage";
import { CallListPage } from "./pages/CallListPage";
import { CallTracePage } from "./pages/CallTracePage";
import { EnvironmentListPage } from "./pages/EnvironmentListPage";
import { EventStreamPage } from "./pages/EventStreamPage";
import { LoginPage } from "./pages/LoginPage";
import { MemberListPage } from "./pages/MemberListPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { OrchestrationDetailPage } from "./pages/OrchestrationDetailPage";
import { OrchestrationListPage } from "./pages/OrchestrationListPage";
import { OverviewPage } from "./pages/OverviewPage";
import { ProjectSettingsPage } from "./pages/ProjectSettingsPage";
import { TaskDetailPage } from "./pages/TaskDetailPage";
import { TopologyPage } from "./pages/TopologyPage";

/**
 * 查询客户端。
 *
 * 重试策略：**只对幂等的 GET 重试**，且只对网络错误与 5xx 重试——
 * 4xx 是契约层的结果，重试没有意义（还会放大写操作的风险）。
 */
function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: (failureCount, error) => {
          if (failureCount >= 2) {
            return false;
          }
          const status = (error as { httpStatus?: number }).httpStatus;
          if (status !== undefined && status >= 400 && status < 500) {
            return false;
          }
          return true;
        },
        staleTime: 5_000,
        refetchOnWindowFocus: false,
      },
      mutations: {
        retry: false,
      },
    },
  });
}

export function App(): JSX.Element {
  return (
    <QueryClientProvider client={useMemo(() => createQueryClient(), [])}>
      <I18nProvider>
        <AuthProvider>
          <ApiBridge>
            <BrowserRouter>
              <AppRoutes />
            </BrowserRouter>
          </ApiBridge>
        </AuthProvider>
      </I18nProvider>
    </QueryClientProvider>
  );
}

/**
 * 把 API 客户端接到会话上。
 *
 * 客户端持**全局**的两件事：令牌读取与认证失效回调。
 * 两者都用 ref 取最新值，避免每次令牌变化都重建客户端（会连带作废查询缓存）。
 */
function ApiBridge({ children }: { children: ReactNode }): JSX.Element {
  const auth = useAuth();
  const authRef = useRef(auth);
  authRef.current = auth;

  const client = useMemo(
    () =>
      new ApiClient({
        getAccessToken: () => authRef.current.accessToken(),
        onUnauthorized: () => {
          authRef.current.expire();
        },
      }),
    [],
  );

  return <ApiProvider client={client}>{children}</ApiProvider>;
}

function AppRoutes(): JSX.Element {
  const { status } = useAuth();
  const location = useLocation();

  if (status === "loading") {
    return <main className="vs-login" />;
  }

  if (status === "anonymous") {
    const returnTo = `${location.pathname}${location.search}`;
    return <LoginPage returnTo={returnTo} />;
  }

  return (
    <Routes>
      <Route
        path="/"
        element={<Navigate to={`/projects/${DEFAULT_PROJECT_ID}/agents`} replace />}
      />
      <Route
        path="/projects/:projectId/overview"
        element={
          <ProjectShell>
            <OverviewPage />
          </ProjectShell>
        }
      />
      <Route
        path="/projects/:projectId/agents"
        element={
          <ProjectShell>
            <AgentListPage />
          </ProjectShell>
        }
      />
      {/*
        V-10 注册向导（console-views §12）。
        路由是静态段 `register`，**必须**排在 `:agentId` 之前——
        React Router 按"静态段优先"排序，两条路由的匹配优先级本来就正确，
        但把静态路由写在前面更不容易被误读成"详情路由的子路径"。
      */}
      <Route
        path="/projects/:projectId/agents/register"
        element={
          <ProjectShell>
            <AgentRegistrationPage />
          </ProjectShell>
        }
      />
      <Route
        path="/projects/:projectId/agents/:agentId"
        element={
          <ProjectShell>
            <AgentDetailPage />
          </ProjectShell>
        }
      />
      <Route
        path="/projects/:projectId/calls"
        element={
          <ProjectShell>
            <CallListPage />
          </ProjectShell>
        }
      />
      <Route
        path="/projects/:projectId/calls/:traceId"
        element={
          <ProjectShell>
            <CallTracePage />
          </ProjectShell>
        }
      />
      <Route
        path="/projects/:projectId/audit-events"
        element={
          <ProjectShell>
            <AuditEventListPage />
          </ProjectShell>
        }
      />
      <Route
        path="/projects/:projectId/events"
        element={
          <ProjectShell>
            <EventStreamPage />
          </ProjectShell>
        }
      />
      <Route
        path="/projects/:projectId/topology"
        element={
          <ProjectShell>
            <TopologyPage />
          </ProjectShell>
        }
      />
      <Route
        path="/projects/:projectId/alerts"
        element={
          <ProjectShell>
            <AlertListPage />
          </ProjectShell>
        }
      />
      <Route
        path="/projects/:projectId/orchestrations"
        element={
          <ProjectShell>
            <OrchestrationListPage />
          </ProjectShell>
        }
      />
      <Route
        path="/projects/:projectId/orchestrations/:orchestrationId"
        element={
          <ProjectShell>
            <OrchestrationDetailPage />
          </ProjectShell>
        }
      />
      {/* 执行记录区的深链（console-views §11.2）：与详情同一个页面。 */}
      <Route
        path="/projects/:projectId/orchestrations/:orchestrationId/executions"
        element={
          <ProjectShell>
            <OrchestrationDetailPage />
          </ProjectShell>
        }
      />
      <Route
        path="/projects/:projectId/alert-rules"
        element={
          <ProjectShell>
            <AlertRuleListPage />
          </ProjectShell>
        }
      />
      <Route
        path="/projects/:projectId/tasks/:taskId"
        element={
          <ProjectShell>
            <TaskDetailPage />
          </ProjectShell>
        }
      />
      {/* 设置类视图（console-views §12.5 / §12.6）。 */}
      <Route
        path="/projects/:projectId/settings"
        element={
          <ProjectShell>
            <ProjectSettingsPage />
          </ProjectShell>
        }
      />
      <Route
        path="/projects/:projectId/environments"
        element={
          <ProjectShell>
            <EnvironmentListPage />
          </ProjectShell>
        }
      />
      <Route
        path="/projects/:projectId/members"
        element={
          <ProjectShell>
            <MemberListPage />
          </ProjectShell>
        }
      />
      <Route
        path="/projects/:projectId/bootstrap-credentials"
        element={
          <ProjectShell>
            <BootstrapCredentialListPage />
          </ProjectShell>
        }
      />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}

/** 项目作用域的外壳：侧导航里的链接需要知道当前项目 ID。 */
function ProjectShell({ children }: { children: ReactNode }): JSX.Element {
  const { projectId = DEFAULT_PROJECT_ID } = useParams<{ projectId: string }>();
  return <Shell projectId={projectId}>{children}</Shell>;
}
