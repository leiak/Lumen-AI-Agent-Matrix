/**
 * API 客户端的 React 上下文。
 *
 * 页面不自己 `new ApiClient`——客户端持有令牌读取与认证失效回调，
 * 这两件事都是**全局**的，做成上下文注入才能让测试替换掉它。
 */
import { createContext, type ReactNode, useContext } from "react";

import type { ApiClient } from "./client";

const ApiContext = createContext<ApiClient | null>(null);

export interface ApiProviderProps {
  client: ApiClient;
  children: ReactNode;
}

export function ApiProvider({ client, children }: ApiProviderProps): JSX.Element {
  return <ApiContext.Provider value={client}>{children}</ApiContext.Provider>;
}

export function useApiClient(): ApiClient {
  const client = useContext(ApiContext);
  if (client === null) {
    throw new Error("useApiClient 必须在 ApiProvider 内使用");
  }
  return client;
}
