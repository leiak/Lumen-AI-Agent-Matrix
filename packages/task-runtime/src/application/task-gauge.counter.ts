/**
 * 任务水位计的**端口**（Port）。
 *
 * 契约依据：`docs/security/rate-quota.md` RQ-19
 * （D4 的占用在**受理时**计入，在**进入终态**时释放）。
 *
 * ## 为什么任务切片自己声明这个端口
 *
 * 水位的**写入**在受理侧（`apps/api`），**释放**在执行侧（`apps/worker-task`）。
 * 两侧是**两个进程**，但必须写**同一个** Redis 键——否则受理时加的水位
 * 永远不会被释放，租户的在途任务数会单调上涨直到被限流。
 *
 * 计数口径住在出向调用切片（`@agentvisor/agent-runtime`），任务切片**不 import** 它
 * （垂直切片之间禁止互相依赖，ES-14）。本端口只声明任务执行器真正需要的
 * 那**一个**动作（释放水位），形状保持最小。
 *
 * 实现由应用装配（`apps/api` 与 `apps/worker-task` 都接同一个实现类）。
 */

/** 任务水位端口。 */
export interface TaskGaugeCounter {
  /**
   * 水位 -1（任务进入终态时调用）。
   *
   * @param scope 计数键，**必须**含租户与项目（RQ-11），
   *   形如 `tenant:<tenant_id>:project:<project_id>:inflight_tasks`。
   */
  decrementGauge(scope: string): Promise<void>;
}
