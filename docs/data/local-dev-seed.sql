-- =============================================================================
-- AgentVisor —— **本地开发种子**（演示租户 / 项目 / 环境 / 项目成员）
-- =============================================================================
-- 用途：让 [local-dev.md §6](../engineering/local-dev.md) 的演示链路
--       （注册智能体 → 心跳 → 调用）在本地**开箱可跑**。
--
-- 为什么需要它：平台**不建 users 表**（C-46，外部 IdP 负责用户），
-- 但项目成员关系（project_members）落在平台自己的库里。
-- 没有这一行种子，演示令牌能通过认证（JWT 校验通过），
-- 却会在权限判定处拿到 `40001 无权访问该项目`——
-- 因为库里根本没有这个项目、没有这个成员。
--
-- 幂等：全部 `ON CONFLICT (id) DO NOTHING`，可重复执行。
--
-- 执行：
--   docker compose -f deploy/compose/docker-compose.yml exec -T postgres \
--     psql -U postgres -d agentvisor -v ON_ERROR_STOP=1 -f - < docs/data/local-dev-seed.sql
--
-- -----------------------------------------------------------------------------
-- ID 的来源（三处必须对得上，改一处就要改三处）：
--   1. `tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8`
--      → realm 的 **硬编码 claim** `tenant_id`
--        （deploy/compose/keycloak/agentvisor-realm.json，oidc-hardcoded-claim-mapper）
--      → 令牌里的 `tenant_id` claim 必须等于它，否则平台认的是另一个租户。
--   2. `9f1c0d7a-4b2e-4a6c-8d3f-5e7a9b1c2d3e`
--      → realm 里 demo 用户的**固定 id**（Keycloak 的 `sub`）
--      → 平台的 owner_id / user_id / actor_id 存的就是 OIDC `sub`。
--   3. `prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8` / `env_01HZY7K9Q2M4N6P8R0T2V4X6Y8`
--      → local-dev.md §6 演示命令里用的项目 / 环境 id。
--      → 注册时按 `(project_id, name)` upsert 环境，这里预置 `dev`。
-- =============================================================================

-- 租户：平台最高隔离边界（C-10）。
INSERT INTO tenants (id, name)
VALUES ('tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8', '本地演示租户')
ON CONFLICT (id) DO NOTHING;

-- 项目：智能体管理边界；owner_id 是 OIDC sub（C-46）。
INSERT INTO projects (id, tenant_id, name, display_name, owner_id)
VALUES (
  'prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8',
  'tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8',
  'local-demo',
  '本地演示项目',
  '9f1c0d7a-4b2e-4a6c-8d3f-5e7a9b1c2d3e'
)
ON CONFLICT (id) DO NOTHING;

-- 环境：注册时按 (project_id, name) upsert；这里预置 dev 与 §6 演示一致。
INSERT INTO environments (id, tenant_id, project_id, name, display_name, is_default)
VALUES (
  'env_01HZY7K9Q2M4N6P8R0T2V4X6Y8',
  'tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8',
  'prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8',
  'dev',
  '本地开发环境',
  true
)
ON CONFLICT (id) DO NOTHING;

-- 项目成员：role → 权限点映射见 docs/security/roles-permissions.md。
-- project_owner 能注册智能体、建凭证、发起调用。
INSERT INTO project_members (id, tenant_id, project_id, user_id, role)
VALUES (
  'mb_01HZY7K9Q2M4N6P8R0T2V4X6Y8',
  'tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8',
  'prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8',
  '9f1c0d7a-4b2e-4a6c-8d3f-5e7a9b1c2d3e',
  'project_owner'
)
ON CONFLICT (id) DO NOTHING;
