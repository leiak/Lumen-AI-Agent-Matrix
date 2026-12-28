-- =====================================================================
-- 迁移：0001_baseline
-- =====================================================================
-- 目的：建立平台基线结构（与 docs/data/database-ddl.sql **逐字节等价**）
--       ，并创建迁移记账表 schema_migrations。
-- 关联裁决：C-10 / C-24 / C-25 / C-26 / C-31 / C-43 / C-48 / C-49 / C-58
-- 可回滚性：可回滚（仅适用于空库：DROP SCHEMA public CASCADE 后重建）
-- 影响表：全部（基线）
-- 前置条件：无
--
-- 说明：
--   1) 本文件是**迁移链的第 0 步**。表结构的唯一真源仍是
--      docs/data/database-ddl.sql（migration.md N-01）；本文件与其等价，
--      漂移由 tools/contract-check/check_migration_baseline.py 在 CI 中比对。
--   2) DDL 块**必须与 database-ddl.sql 逐字节一致**，改基线要同时改两处，
--      且只能通过"改真源 → 重新生成本文件"的方式（禁止手改本文件）。
--   3) 迁移在**单个事务内**完成（N-05b）：DDL 块自带 BEGIN/COMMIT；
--      失败整体回滚。schema_migrations 建在事务之前——它只被 runner
--      **成功后**写入记录，失败时留空表不影响正确性。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 迁移记账表（apps/migrate/entrypoint.sh 依赖它）
-- ---------------------------------------------------------------------
-- 字段与 runner 的 INSERT 完全对应：version / name / checksum /
-- applied_at / execution_ms。checksum 是迁移文件内容的 SHA-256，
-- 用于识别"已执行的迁移文件被事后改过"（migration.md N-08）。
CREATE TABLE IF NOT EXISTS schema_migrations (
  version       TEXT PRIMARY KEY CHECK (version ~ '^[0-9]{4}$'),
  name          TEXT NOT NULL,
  checksum      TEXT NOT NULL,
  applied_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  execution_ms  INTEGER NOT NULL DEFAULT 0 CHECK (execution_ms >= 0)
);
COMMENT ON TABLE schema_migrations IS '迁移记账表。记录已应用的迁移版本与文件校验和。';

-- >>> BEGIN DDL-BASELINE（与 docs/data/database-ddl.sql 逐字节一致）
-- =====================================================================
-- AgentVisor 数据库 DDL (PostgreSQL 16)
-- =====================================================================
-- 版本：1.0.0
-- 对应契约：docs/contracts/error-codes.yaml v1.1.0
-- 裁决来源：docs/conflict-ledger.md (C-01..C-60)
--
-- 设计约束（由 ADR-0009 固化，改动前必须读该 ADR）：
--   1. 除 tenants 外，所有业务表必须带 tenant_id TEXT NOT NULL。
--      冗余存储换取"隔离可判定"，不依赖 JOIN 反推。
--   2. 每个业务表启用 Row Level Security，策略基于
--      current_setting('app.tenant_id')。数据访问层在每次借出连接前
--      执行 SELECT set_config('app.tenant_id', $1, true)（事务内局部作用域），
--      作为应用层 WHERE 漏写时的兜底。
--      注意：不能写成 `SET LOCAL app.tenant_id = $1` —— PostgreSQL 的 SET 是
--      utility 语句，不接受参数占位符，直接语法错误。
--   3. 所有枚举列使用 CHECK 约束，不用 PG ENUM 类型（加值需 ALTER TYPE，
--      迁移成本高且锁表）。
--   4. 所有主键带 ID 前缀 CHECK，与 docs/glossary.md 的 ID 规范一致。
--   5. 唯一索引一律以 tenant_id 打头，保证租户内唯一。
--   6. 时间列使用 TIMESTAMPTZ，存 UTC。
--
-- 执行方式：
--   psql -v ON_ERROR_STOP=1 -f database-ddl.sql
--   docker run --rm -d -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:16-alpine
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- 扩展
-- ---------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pgcrypto;        -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS btree_gin;       -- JSONB 索引
CREATE EXTENSION IF NOT EXISTS pg_trgm;         -- 名称模糊搜索

-- ---------------------------------------------------------------------
-- 0. 租户与平台级配置
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS tenants (
  id              TEXT PRIMARY KEY CHECK (id ~ '^tn_[0-9A-HJKMNP-TV-Z]{26}$'),
  name            TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'suspended', 'closed')),
  settings        JSONB NOT NULL DEFAULT '{}',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE tenants IS '租户。平台最高隔离边界。';

-- 平台级默认配置（限流默认值、告警默认规则、保留期等）。
-- 不带 tenant_id：属于平台自身，不是租户数据。
CREATE TABLE IF NOT EXISTS platform_settings (
  key             TEXT PRIMARY KEY,
  value           JSONB NOT NULL,
  description     TEXT,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE platform_settings IS '平台级配置。键值对。';

-- ---------------------------------------------------------------------
-- 1. 项目、环境、成员
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS projects (
  id              TEXT PRIMARY KEY CHECK (id ~ '^prj_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  name            TEXT NOT NULL,
  display_name    TEXT,
  description     TEXT,
  owner_id        TEXT NOT NULL,               -- OIDC sub，非平台自建用户
  status          TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'archived', 'deleted')),
  settings        JSONB NOT NULL DEFAULT '{}', -- 含 rate_limits / allow_custom_env
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at      TIMESTAMPTZ
);
-- 名称唯一性作用域为租户，且大小写不敏感（表达式唯一索引不能用表约束声明）
CREATE UNIQUE INDEX uq_projects_tenant_name ON projects (tenant_id, lower(name));
CREATE INDEX idx_projects_tenant ON projects (tenant_id) WHERE deleted_at IS NULL;
COMMENT ON TABLE projects IS '项目。智能体管理边界，但智能体定义本身属租户级目录。';

CREATE TABLE IF NOT EXISTS environments (
  id              TEXT PRIMARY KEY CHECK (id ~ '^env_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  display_name    TEXT,
  is_default      BOOLEAN NOT NULL DEFAULT false,
  config          JSONB NOT NULL DEFAULT '{}',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_environments_project_name UNIQUE (project_id, name),
  CONSTRAINT ck_environments_name CHECK (name ~ '^[a-z][a-z0-9_-]{1,31}$')
);
CREATE INDEX idx_environments_tenant_project ON environments (tenant_id, project_id);
COMMENT ON TABLE environments IS '项目环境。注册时按 (project_id, name) upsert。';

CREATE TABLE IF NOT EXISTS project_members (
  id              TEXT PRIMARY KEY CHECK (id ~ '^mb_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL,               -- OIDC sub
  role            TEXT NOT NULL
                    CHECK (role IN ('project_owner','project_admin','developer',
                                    'operator','invoker','viewer')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_project_members UNIQUE (project_id, user_id)
);
CREATE INDEX idx_project_members_tenant ON project_members (tenant_id, project_id);
COMMENT ON TABLE project_members IS '项目成员与角色。角色→权限点映射见 docs/security/roles-permissions.md。';

-- ---------------------------------------------------------------------
-- 2. 智能体目录（租户级）
--    C-06 裁决：AgentDefinition 是租户级资产，可跨项目部署，
--    因此不加 project_id；项目可见性由 agent_deployments 决定。
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS agents (
  id                          TEXT PRIMARY KEY CHECK (id ~ '^agt_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id                   TEXT NOT NULL REFERENCES tenants(id),
  name                        TEXT NOT NULL,
  display_name                TEXT,
  type                        TEXT NOT NULL
                                CHECK (type IN ('llm_agent','workflow_agent','api_agent',
                                                'rpa_agent','human_agent','tool_agent')),
  vendor                      TEXT,
  description                 TEXT,
  tags                        TEXT[] NOT NULL DEFAULT '{}',
  owner_team                  TEXT,
  status                      TEXT NOT NULL DEFAULT 'active'
                                CHECK (status IN ('active','archived','deleted')),
  latest_active_version_id    TEXT,            -- FK 在 agent_versions 建好后补
  created_by                  TEXT NOT NULL,
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at                  TIMESTAMPTZ
);
-- 名称唯一性作用域为租户，且大小写不敏感（表达式唯一索引不能用表约束声明）
CREATE UNIQUE INDEX uq_agents_tenant_name ON agents (tenant_id, lower(name));
CREATE INDEX idx_agents_tenant_type ON agents (tenant_id, type) WHERE deleted_at IS NULL;
CREATE INDEX idx_agents_tags ON agents USING gin (tags);
COMMENT ON TABLE agents IS '智能体定义（租户级目录对象）。';

CREATE TABLE IF NOT EXISTS agent_versions (
  id              TEXT PRIMARY KEY CHECK (id ~ '^agv_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  agent_id        TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  version         TEXT NOT NULL,
  manifest        JSONB NOT NULL,              -- 唯一真源（C-49 裁决）
  manifest_hash   TEXT NOT NULL,              -- SHA-256(canonical_json(manifest))
  status          TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active','deprecated','retired')),
  changelog       TEXT,
  deprecate_after DATE,
  retire_after    DATE,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_agent_versions UNIQUE (agent_id, version),
  CONSTRAINT ck_agent_versions_semver CHECK (version ~ '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$')
);
CREATE INDEX idx_agent_versions_tenant_agent ON agent_versions (tenant_id, agent_id);
COMMENT ON TABLE agent_versions IS '智能体版本。manifest 列为唯一真源，capabilities 表为派生索引。';

ALTER TABLE agents
  DROP CONSTRAINT IF EXISTS fk_agents_latest_version;
ALTER TABLE agents
  ADD CONSTRAINT fk_agents_latest_version
  FOREIGN KEY (latest_active_version_id) REFERENCES agent_versions(id);

-- 派生索引表：可由 agent_versions.manifest 重建，不承载独立事实。
CREATE TABLE IF NOT EXISTS capabilities (
  id                TEXT PRIMARY KEY CHECK (id ~ '^cap_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id         TEXT NOT NULL REFERENCES tenants(id),
  agent_version_id  TEXT NOT NULL REFERENCES agent_versions(id) ON DELETE CASCADE,
  name              TEXT NOT NULL,
  description       TEXT,
  input_schema      JSONB NOT NULL,
  output_schema     JSONB NOT NULL,
  supports_stream   BOOLEAN NOT NULL DEFAULT false,
  supports_async    BOOLEAN NOT NULL DEFAULT false,
  dangerous         BOOLEAN NOT NULL DEFAULT false,
  tags              TEXT[] NOT NULL DEFAULT '{}',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_capabilities_version_name UNIQUE (agent_version_id, name)
);
CREATE INDEX idx_capabilities_tenant ON capabilities (tenant_id, agent_version_id);
COMMENT ON TABLE capabilities IS '能力派生索引。由 manifest 同步重建，禁止直接写。';

-- 部署绑定：路由单元。同一 (project, env, agent) 可存在多个 version，
-- 靠 weight 做灰度分流（C-21 裁决）。
-- 不引用 instance_id —— 实例是部署的副本，关系由 agent_instances.deployment_id 表达，
-- 从而支持同一版本多副本（HA），同时保证路由单元唯一。
CREATE TABLE IF NOT EXISTS agent_deployments (
  id                    TEXT PRIMARY KEY CHECK (id ~ '^dep_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id             TEXT NOT NULL REFERENCES tenants(id),
  project_id            TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment_id        TEXT NOT NULL REFERENCES environments(id),
  agent_id              TEXT NOT NULL REFERENCES agents(id),
  version_id            TEXT NOT NULL REFERENCES agent_versions(id),
  status                TEXT NOT NULL DEFAULT 'draft'   -- 期望态
                          CHECK (status IN ('draft','registering','enabled',
                                            'disabled','deprecated','deleted')),
  runtime_status        TEXT NOT NULL DEFAULT 'unknown' -- 派生态（只读）
                          CHECK (runtime_status IN ('online','degraded','offline',
                                                    'disabled','unknown')),
  weight                INT  NOT NULL DEFAULT 100 CHECK (weight BETWEEN 0 AND 10000),
  display_name_override TEXT,
  config                JSONB NOT NULL DEFAULT '{}',
  created_by            TEXT NOT NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at            TIMESTAMPTZ
);
-- 唯一键含 version_id：允许同环境多版本共存（灰度前提），
-- 同时阻止同一版本被重复部署到同一环境。
CREATE UNIQUE INDEX uq_agent_deployments_active
  ON agent_deployments (tenant_id, project_id, environment_id, agent_id, version_id)
  WHERE status <> 'deleted';
-- 路由索引：一次查找拿到该 agent 在该环境下的全部 enabled 候选，按 weight 加权随机。
CREATE INDEX idx_agent_deployments_route
  ON agent_deployments (tenant_id, project_id, environment_id, agent_id)
  WHERE status = 'enabled';
CREATE INDEX idx_agent_deployments_version ON agent_deployments (tenant_id, version_id);
COMMENT ON TABLE agent_deployments IS
  '智能体在项目环境中的部署绑定（路由单元）。status=期望态，runtime_status=派生态。';

CREATE TABLE IF NOT EXISTS agent_instances (
  id                    TEXT PRIMARY KEY CHECK (id ~ '^inst_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id             TEXT NOT NULL REFERENCES tenants(id),
  agent_id              TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  deployment_id         TEXT REFERENCES agent_deployments(id) ON DELETE SET NULL,
  runtime               JSONB NOT NULL,        -- 运行时配置快照（不含密钥）
  health_status         TEXT NOT NULL DEFAULT 'unknown'
                          CHECK (health_status IN ('unknown','healthy','degraded',
                                                  'unhealthy','unreachable')),
  last_heartbeat_at     TIMESTAMPTZ,
  last_status_report_at TIMESTAMPTZ,
  -- 人工下线标记（C-84）：运维通过 offlineAgent 置位、onlineAgent 清除。
  -- 它是**实例上的状态位**，不是证据行——证据是时间序列，下一条心跳就会盖掉它，
  -- 因此人工下线若落成 status_report 证据则毫无意义。
  -- 置位时 Health Evaluator 无条件判 unreachable（规则 -1），且只能由 onlineAgent 清除（I-22）。
  manually_offlined      BOOLEAN NOT NULL DEFAULT false,
  resources             JSONB NOT NULL DEFAULT '{}',
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_agent_instances_tenant_agent ON agent_instances (tenant_id, agent_id);
CREATE INDEX idx_agent_instances_deployment ON agent_instances (tenant_id, deployment_id);
CREATE INDEX idx_agent_instances_manual_offline
  ON agent_instances (tenant_id, agent_id) WHERE manually_offlined;
COMMENT ON TABLE agent_instances IS
  '智能体运行时实例（部署的副本）。health_status 为观测态（见 state-machines.md）。';

-- ---------------------------------------------------------------------
-- 3. 凭证（C-15 裁决：拆分入向/出向）
--    inbound  : 智能体持有，平台只存 hash + prefix，用于校验心跳/注册
--    outbound : 平台持有用于调用智能体，必须可解密 → 信封加密
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS agent_credentials_inbound (
  id              TEXT PRIMARY KEY CHECK (id ~ '^cred_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  agent_id        TEXT REFERENCES agents(id) ON DELETE CASCADE,
  type            TEXT NOT NULL DEFAULT 'api_key'
                    CHECK (type IN ('api_key','mtls','bootstrap')),
  key_hash        TEXT NOT NULL,               -- argon2id，单向，不可逆（校验用）
  key_lookup      TEXT NOT NULL,               -- HMAC-SHA256(pepper, key)，确定性，可索引（反查用）
  key_prefix      TEXT NOT NULL,               -- 展示用前缀，如 ak_live_ab12
  scope           TEXT NOT NULL DEFAULT 'agent'
                    CHECK (scope IN ('agent','tenant')),
  -- AS-01 §1.1 的四种组合只有两种合法，另两种是"非法组合"（服务端 40008）：
  --   bootstrap + tenant → 租户级自举凭证，**agent_id 必须为空**
  --     （它的用途就是注册该租户的**第一个**智能体，那时还不存在 agent 可挂）；
  --   api_key / mtls + agent → 智能体级凭证，**必须挂到某个 agent**。
  -- 把这条约束下沉到库里，"非法组合"就不是只在服务端拦一道，而是**根本存不进去**。
  CHECK (
    (type = 'bootstrap' AND scope = 'tenant' AND agent_id IS NULL)
    OR (type IN ('api_key','mtls') AND scope = 'agent' AND agent_id IS NOT NULL)
  ),
  status          TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active','revoked','expired')),
  expires_at      TIMESTAMPTZ,
  last_used_at    TIMESTAMPTZ,
  rotated_from    TEXT REFERENCES agent_credentials_inbound(id),
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at      TIMESTAMPTZ
);
CREATE INDEX idx_cred_inbound_agent ON agent_credentials_inbound (tenant_id, agent_id)
  WHERE status = 'active';
-- 反查索引落在 key_lookup 上：argon2id 的盐是随机的，同一明文每次哈希都不同，
-- 因此 key_hash **无法**用于等值查找（C-71）。key_lookup 是以 pepper 为密钥的
-- 确定性 HMAC，可以直接命中索引。
CREATE INDEX idx_cred_inbound_lookup ON agent_credentials_inbound (key_lookup);
COMMENT ON TABLE agent_credentials_inbound IS
  '入向凭证。智能体持有，平台存哈希。bootstrap 类型用于首次注册。';

CREATE TABLE IF NOT EXISTS agent_credentials_outbound (
  id                TEXT PRIMARY KEY CHECK (id ~ '^cred_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id         TEXT NOT NULL REFERENCES tenants(id),
  agent_id          TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  type              TEXT NOT NULL DEFAULT 'api_key'
                      CHECK (type IN ('api_key','oauth2','mtls')),
  secret_ref        TEXT NOT NULL,             -- 指向密钥服务的引用
  ciphertext        BYTEA,                     -- 信封加密后的密钥体
  kek_id            TEXT,                      -- 主密钥标识
  key_prefix        TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'active'
                      CHECK (status IN ('active','revoked','expired')),
  expires_at        TIMESTAMPTZ,
  last_used_at      TIMESTAMPTZ,
  rotated_from      TEXT REFERENCES agent_credentials_outbound(id),
  created_by        TEXT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at        TIMESTAMPTZ
);
CREATE INDEX idx_cred_outbound_agent ON agent_credentials_outbound (tenant_id, agent_id)
  WHERE status = 'active';
COMMENT ON TABLE agent_credentials_outbound IS
  '出向凭证。平台持有用于调用智能体。密文与 kek_id 分离，支持 KEK 轮换。';

-- ---------------------------------------------------------------------
-- 4. 健康证据（C-08 裁决：证据与判定分离）
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS agent_health_evidence (
  id                BIGSERIAL PRIMARY KEY,
  tenant_id         TEXT NOT NULL REFERENCES tenants(id),
  agent_id          TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  instance_id       TEXT NOT NULL REFERENCES agent_instances(id) ON DELETE CASCADE,
  deployment_id     TEXT REFERENCES agent_deployments(id) ON DELETE CASCADE,
  source            TEXT NOT NULL
                      CHECK (source IN ('heartbeat','probe','status_report','invoke')),
  observed_status   TEXT NOT NULL
                      CHECK (observed_status IN ('healthy','degraded','unhealthy','unreachable')),
  observed_at       TIMESTAMPTZ NOT NULL,
  consecutive_fail  INT NOT NULL DEFAULT 0,
  detail            JSONB NOT NULL DEFAULT '{}',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_health_evidence_lookup
  ON agent_health_evidence (tenant_id, instance_id, source, observed_at DESC);
CREATE INDEX idx_health_evidence_agent_time
  ON agent_health_evidence (tenant_id, agent_id, observed_at DESC);
COMMENT ON TABLE agent_health_evidence IS
  '健康证据表。三条来源路径只写证据，由 Health Evaluator 统一裁决状态。';

-- ---------------------------------------------------------------------
-- 5. 依赖关系（C-25 裁决：拓扑 depends_on 边的存储）
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS agent_dependencies (
  -- C-61：依赖边使用独立前缀 adp_，与部署 dep_ 区分，避免两类实体撞号
  id                  TEXT PRIMARY KEY CHECK (id ~ '^adp_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id           TEXT NOT NULL REFERENCES tenants(id),
  project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_agent_id     TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  source_capability   TEXT,
  target_agent_id     TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  target_capability   TEXT,
  kind                TEXT NOT NULL
                        CHECK (kind IN ('runtime_dep','business_dep')),
  source              TEXT NOT NULL DEFAULT 'manifest'
                        CHECK (source IN ('manifest','observed')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_agent_dependencies UNIQUE
    (tenant_id, project_id, source_agent_id, source_capability,
     target_agent_id, target_capability, kind)
);
CREATE INDEX idx_agent_dependencies_src ON agent_dependencies (tenant_id, project_id, source_agent_id);
CREATE INDEX idx_agent_dependencies_tgt ON agent_dependencies (tenant_id, project_id, target_agent_id);
COMMENT ON TABLE agent_dependencies IS
  '智能体依赖。runtime_dep 由调用链自动反填，business_dep 由 Manifest 声明。';

-- ---------------------------------------------------------------------
-- 6. 配置项（C-26 裁决：6 层配置继承的存储）
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS agent_config_items (
  id              TEXT PRIMARY KEY CHECK (id ~ '^cfg_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  scope_type      TEXT NOT NULL
                    CHECK (scope_type IN ('platform','tenant','project','environment',
                                          'deployment','instance')),
  scope_id        TEXT NOT NULL,
  key             TEXT NOT NULL,
  value_json      JSONB NOT NULL,
  version         INT NOT NULL DEFAULT 1,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_agent_config_items UNIQUE (tenant_id, scope_type, scope_id, key)
);
CREATE INDEX idx_agent_config_scope ON agent_config_items (tenant_id, scope_type, scope_id);
COMMENT ON TABLE agent_config_items IS
  '配置项。层级合并顺序：platform→tenant→project→environment→deployment→instance，'
  '逐层 deep-merge，数组整体替换。';

-- ---------------------------------------------------------------------
-- 7. 调用记录与异步任务
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS call_records (
  id                TEXT PRIMARY KEY CHECK (id ~ '^call_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id         TEXT NOT NULL REFERENCES tenants(id),
  trace_id          TEXT NOT NULL,
  request_id        TEXT NOT NULL,
  project_id        TEXT NOT NULL REFERENCES projects(id),
  environment_id    TEXT NOT NULL REFERENCES environments(id),
  deployment_id     TEXT NOT NULL REFERENCES agent_deployments(id),
  agent_id          TEXT NOT NULL REFERENCES agents(id),
  version_id        TEXT NOT NULL REFERENCES agent_versions(id),  -- C-22 裁决
  capability        TEXT NOT NULL,
  caller_id         TEXT,
  call_kind         TEXT NOT NULL DEFAULT 'invoke'                 -- C-60 裁决
                      CHECK (call_kind IN ('invoke','stream','async','debug','orchestration')),
  result            TEXT NOT NULL
                      CHECK (result IN ('success','biz_error','timeout','rejected',
                                        'adapter_error','platform_error')),
  biz_code          INT,
  http_status       INT,
  duration_ms       INT,
  hit_weight        INT,                                          -- C-21 裁决
  input_size        INT,
  output_size       INT,
  error_message     TEXT,
  started_at        TIMESTAMPTZ NOT NULL,
  finished_at       TIMESTAMPTZ,
  meta              JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_call_records_trace ON call_records (tenant_id, trace_id);
CREATE INDEX idx_call_records_project_time ON call_records (tenant_id, project_id, started_at DESC);
CREATE INDEX idx_call_records_agent_time ON call_records (tenant_id, agent_id, started_at DESC);
CREATE INDEX idx_call_records_capability ON call_records (tenant_id, capability, started_at DESC);
COMMENT ON TABLE call_records IS '调用记录。call_kind=debug 的记录不计入 SLA 指标。';

CREATE TABLE IF NOT EXISTS tasks (
  id                TEXT PRIMARY KEY CHECK (id ~ '^tsk_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id         TEXT NOT NULL REFERENCES tenants(id),
  call_id           TEXT REFERENCES call_records(id),
  project_id        TEXT NOT NULL REFERENCES projects(id),
  deployment_id     TEXT NOT NULL REFERENCES agent_deployments(id),
  agent_id          TEXT NOT NULL REFERENCES agents(id),          -- C-108
  version_id        TEXT NOT NULL REFERENCES agent_versions(id),  -- C-108
  capability        TEXT NOT NULL,                               -- C-108
  caller_id         TEXT NOT NULL,                               -- C-108
  trace_id          TEXT NOT NULL,                               -- C-108
  request_id        TEXT NOT NULL,                               -- C-108
  request_payload   JSONB NOT NULL,                              -- C-108：受理时的请求体，执行器据此重放
  status            TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','running','succeeded','failed',
                                        'canceled','timeout')),
  progress          INT NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  result            JSONB,      -- 大结果（>256KB）存 {"__ref":"s3://..."}
  error_code        INT,
  error_message     TEXT,
  cancel_failed     BOOLEAN NOT NULL DEFAULT false,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at       TIMESTAMPTZ
);
CREATE INDEX idx_tasks_tenant_status ON tasks (tenant_id, project_id, status, created_at DESC);
CREATE INDEX idx_tasks_call ON tasks (call_id);
CREATE INDEX idx_tasks_agent_time ON tasks (tenant_id, agent_id, created_at DESC);
COMMENT ON TABLE tasks IS '异步任务。最长 24h，超时置 timeout 并返回 30009。';

-- ---------------------------------------------------------------------
-- 8. 审计与事件总线
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS audit_events (
  id              TEXT PRIMARY KEY CHECK (id ~ '^aud_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  project_id      TEXT,
  actor_id        TEXT NOT NULL,
  actor_type      TEXT NOT NULL CHECK (actor_type IN ('user','system','agent')),
  action          TEXT NOT NULL,
  resource_type   TEXT NOT NULL,
  resource_id     TEXT,
  trace_id        TEXT,
  ip              TEXT,
  user_agent      TEXT,
  detail          JSONB NOT NULL DEFAULT '{}',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_tenant_time ON audit_events (tenant_id, created_at DESC);
CREATE INDEX idx_audit_project_time ON audit_events (tenant_id, project_id, created_at DESC);
CREATE INDEX idx_audit_resource ON audit_events (tenant_id, resource_type, resource_id);
CREATE INDEX idx_audit_trace ON audit_events (tenant_id, trace_id);
COMMENT ON TABLE audit_events IS '审计事件。所有写操作 100% 覆盖。';

CREATE TABLE IF NOT EXISTS event_outbox (
  id                TEXT PRIMARY KEY CHECK (id ~ '^evt_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id         TEXT NOT NULL REFERENCES tenants(id),
  project_id        TEXT,
  event_type        TEXT NOT NULL,
  aggregate_type    TEXT NOT NULL,
  aggregate_id      TEXT NOT NULL,
  payload           JSONB NOT NULL,
  dedupe_key        TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','published','failed','dead_lettered')),
  attempts          INT NOT NULL DEFAULT 0,
  next_retry_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error        TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at      TIMESTAMPTZ,
  dead_lettered_at  TIMESTAMPTZ
);
CREATE UNIQUE INDEX uq_event_outbox_dedupe ON event_outbox (dedupe_key);
CREATE INDEX idx_event_outbox_pending ON event_outbox (status, next_retry_at)
  WHERE status IN ('pending','failed');
CREATE INDEX idx_event_outbox_project_stream ON event_outbox (tenant_id, project_id, created_at, id);
COMMENT ON TABLE event_outbox IS
  '事件发件箱。交付语义 at-least-once，消费端必须按 event_id 幂等。';

-- ---------------------------------------------------------------------
-- 9. 告警（C-24 裁决：补齐告警实例表）
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS alert_rules (
  id              TEXT PRIMARY KEY CHECK (id ~ '^alr_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  target_type     TEXT NOT NULL CHECK (target_type IN ('agent','deployment','project')),
  target_id       TEXT,
  metric          TEXT NOT NULL
                    CHECK (metric IN ('error_rate','p99_latency_ms','qps','heartbeat_lost',
                                      'offline_duration_sec','inflight','task_fail_rate')),
  operator        TEXT NOT NULL CHECK (operator IN ('gt','gte','lt','lte','eq')),
  threshold       NUMERIC NOT NULL,
  window_sec      INT NOT NULL CHECK (window_sec > 0),
  severity        TEXT NOT NULL CHECK (severity IN ('info','warning','critical')),
  channels        JSONB NOT NULL DEFAULT '[]',
  expr            TEXT,             -- 唯一 PromQL 语义（C-29 裁决）
  enabled         BOOLEAN NOT NULL DEFAULT true,
  strike_count    INT NOT NULL DEFAULT 0,     -- 去抖计数：连续满足条件的次数（ADR-0018 决策 8 / C-118）
  recovery_count  INT NOT NULL DEFAULT 0,     -- 去抖计数：连续不满足条件的次数（ADR-0018 决策 8 / C-118）
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_alert_rules_project ON alert_rules (tenant_id, project_id);
CREATE INDEX idx_alert_rules_target ON alert_rules (tenant_id, target_type, target_id);
COMMENT ON TABLE alert_rules IS '告警规则。alr_ 前缀。';

CREATE TABLE IF NOT EXISTS alerts (
  id              TEXT PRIMARY KEY CHECK (id ~ '^alt_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  rule_id         TEXT NOT NULL REFERENCES alert_rules(id) ON DELETE CASCADE,
  target_type     TEXT NOT NULL CHECK (target_type IN ('agent','deployment','project')),
  target_id       TEXT,
  severity        TEXT NOT NULL CHECK (severity IN ('info','warning','critical')),
  status          TEXT NOT NULL DEFAULT 'firing'
                    CHECK (status IN ('firing','resolved','acked')),
  message         TEXT NOT NULL,
  metric_value    NUMERIC,
  started_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at     TIMESTAMPTZ,
  ack_by          TEXT,
  ack_at          TIMESTAMPTZ,
  notify_state    JSONB NOT NULL DEFAULT '{}',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_alerts_project_status ON alerts (tenant_id, project_id, status, started_at DESC);
CREATE INDEX idx_alerts_rule_status ON alerts (tenant_id, rule_id, status);
COMMENT ON TABLE alerts IS '告警实例。alt_ 前缀，与规则 alr_ 区分。';

-- ---------------------------------------------------------------------
-- 10. 编排（C-23 裁决：补 Temporal 关联列）
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS orchestrations (
  id                        TEXT PRIMARY KEY CHECK (id ~ '^orc_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id                 TEXT NOT NULL REFERENCES tenants(id),
  project_id                TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment_id            TEXT NOT NULL REFERENCES environments(id),
  name                      TEXT NOT NULL,
  version                   TEXT NOT NULL,
  dsl                       JSONB NOT NULL,
  status                    TEXT NOT NULL DEFAULT 'draft'
                              CHECK (status IN ('draft','active','disabled','archived')),
  temporal_workflow_id      TEXT,
  temporal_run_id           TEXT,
  last_execution_id         TEXT,
  last_execution_status     TEXT
                              CHECK (last_execution_status IS NULL OR
                                     last_execution_status IN ('running','completed',
                                                               'failed','canceled','timeout')),
  created_by                TEXT NOT NULL,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_orchestrations_name_version
  ON orchestrations (tenant_id, project_id, environment_id, name, version);
CREATE INDEX idx_orchestrations_project ON orchestrations (tenant_id, project_id);
COMMENT ON TABLE orchestrations IS '编排定义。平台只存 DSL 与执行态镜像，执行由 Temporal 承载。';

CREATE TABLE IF NOT EXISTS orchestration_executions (
  id                TEXT PRIMARY KEY CHECK (id ~ '^exec_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id         TEXT NOT NULL REFERENCES tenants(id),
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  orchestration_id  TEXT NOT NULL REFERENCES orchestrations(id) ON DELETE CASCADE,
  temporal_run_id   TEXT NOT NULL,
  status            TEXT NOT NULL
                      CHECK (status IN ('running','completed','failed','canceled','timeout')),
  trace_id          TEXT,
  inputs            JSONB NOT NULL DEFAULT '{}',
  outputs           JSONB,
  error_code        INT,
  error_message     TEXT,
  node_states       JSONB NOT NULL DEFAULT '[]',  -- 执行态镜像，供控制台渲染
  started_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at       TIMESTAMPTZ
);
CREATE INDEX idx_orch_exec_project ON orchestration_executions (tenant_id, project_id, started_at DESC);
CREATE INDEX idx_orch_exec_run ON orchestration_executions (temporal_run_id);
COMMENT ON TABLE orchestration_executions IS '编排执行记录。node_states 是从 Temporal Query 读回的镜像。';

-- ---------------------------------------------------------------------
-- 11. 幂等记录（C-72 裁决：Idempotency-Key 语义需要持久化）
--     同一 (tenant, project, key) 只允许绑定**一个**请求体摘要；
--     再次出现且摘要不同 → 10010 IDEMPOTENCY_KEY_CONFLICT。
--     response_data 存的是**首次响应的 data**（不含任何凭证明文），
--     因为凭证明文只下发一次，幂等重放也不重复下发。
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS idempotency_records (
  id              TEXT PRIMARY KEY CHECK (id ~ '^idr_[0-9A-HJKMNP-TV-Z]{26}$'),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  request_hash    TEXT NOT NULL,              -- SHA-256(canonical_json(请求体))
  response_status INT NOT NULL,               -- 首次响应的 HTTP 状态
  response_data   JSONB,                      -- 首次响应的 data（已剔除凭证明文）
  expires_at      TIMESTAMPTZ NOT NULL,        -- 幂等窗口到期（默认 24 小时）
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_idempotency_records UNIQUE (tenant_id, project_id, idempotency_key)
);
CREATE INDEX idx_idempotency_records_expiry ON idempotency_records (expires_at);
CREATE INDEX idx_idempotency_records_project ON idempotency_records (tenant_id, project_id);
COMMENT ON TABLE idempotency_records IS
  '幂等记录。保存 Idempotency-Key → 请求体摘要 → 首次结果 的映射，窗口默认 24 小时。';

-- ---------------------------------------------------------------------
-- 12. Row Level Security
--     应用层：Repository 方法首参强制 ctx: RequestContext，
--             由数据访问层统一注入 tenant_id 条件。
--     数据层：本段策略兜底，防止应用层 WHERE 漏写。
-- ---------------------------------------------------------------------

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'projects','environments','project_members','agents','agent_versions','capabilities',
    'agent_instances','agent_deployments','agent_credentials_inbound',
    'agent_credentials_outbound','agent_health_evidence','agent_dependencies',
    'agent_config_items','call_records','tasks','audit_events','event_outbox',
    'alert_rules','alerts','orchestrations','orchestration_executions',
    'idempotency_records'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (tenant_id = current_setting(''app.tenant_id'', true)) '
      'WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true))',
      'p_' || t, t
    );
  END LOOP;
END $$;

-- 认证前置查询的唯一例外（R-08，租户隔离 §2）：
--
-- 认证阶段**还不知道租户**。bootstrap key 就是典型例子——它本身是**租户级**凭证，
-- 用途是帮这个租户注册**第一个**智能体；拿到它之前，平台手里没有任何 tenant_id。
-- 而统一策略 `tenant_id = current_setting('app.tenant_id', true)` 在未设置租户上下文时
-- **匹配不到任何行**（fail-closed），于是"按 key 反查凭证"这一步会被挡死。
--
-- 因此给 `agent_credentials_inbound` 单独开一条**只对 SELECT 生效**的例外策略：
--
--   ① 只对 SELECT 生效：UPDATE / DELETE / INSERT 不受它影响，写操作仍按 tenant_id 匹配；
--   ② 条件是"本行的 key_lookup == 调用方**刚出示的那把 key** 的 HMAC"——
--      拿不到别人的 key，就算伪造请求头也构造不出匹配的 key_lookup；
--   ③ 未设置 app.key_lookup 时 current_setting 返回 NULL → 条件求值为 NULL → 匹配不到任何行
--      （仍然是 fail-closed，不会退化成"看到全部凭证"）；
--   ④ 查到行之后，平台立刻拿到 tenant_id，后续所有查询都在带租户上下文的事务里进行。
--
-- 这条例外是**认证的必经之路**，不是可选优化——去掉它，bootstrap 主体根本无法认证。
CREATE POLICY p_agent_credentials_inbound_lookup ON agent_credentials_inbound
  FOR SELECT USING (key_lookup = current_setting('app.key_lookup', true));

-- 说明：
--   current_setting('app.tenant_id', true) 的第二参数为 true 表示"未设置时返回 NULL"，
--   而不是抛错。未设置时策略不匹配任何行 → 查询返回空集（fail-closed）。
--   数据访问层在每次借出连接后执行：
--     SELECT set_config('app.tenant_id', $1, true);
--   第三个参数 true 表示"仅当前事务"（等价于 SET LOCAL）。
--   注意它需在事务内生效，连接池借出后应保证事务边界。

-- !!! 关键前提：RLS 对超级用户无效 !!!
--   PostgreSQL 规定超级用户与带 BYPASSRLS 属性的角色**始终绕过** RLS，
--   即使表上启用了 FORCE ROW LEVEL SECURITY。
--   实测结论（见 VERIFICATION.md）：以 postgres（超级用户）连接时，
--   跨租户查询仍能读到全部行 → 隔离形同虚设。
--   因此应用连接角色必须满足：NOSUPERUSER + NOBYPASSRLS。
--   迁移脚本与运维排障可用超级用户连接，但需自行保证不遗漏 tenant_id 条件。

-- ---------------------------------------------------------------------
-- 13. 应用角色（生产必须使用此角色或等价角色）
-- ---------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'visor_app') THEN
    -- 关键：NOSUPERUSER NOBYPASSRLS —— 保证 RLS 生效
    CREATE ROLE visor_app LOGIN PASSWORD 'CHANGE_ME_IN_DEPLOY' NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO visor_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO visor_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO visor_app;

-- 未来新建表的默认权限（迁移脚本建表时自动授权）
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO visor_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO visor_app;

-- ---------------------------------------------------------------------
-- 14. 种子数据（幂等）
-- ---------------------------------------------------------------------

INSERT INTO platform_settings (key, value, description) VALUES
  ('rate_limits.default', '{"project_qps":100,"agent_qps":10,"stream_connections_per_project":50,
     "async_tasks_per_project":1000,"register_per_min_per_project":10,"max_payload_bytes":1048576}',
   '平台级限流默认值，可在 projects.settings.rate_limits 覆盖'),
  ('alert_rules.default', '[{"name":"agent_offline","metric":"heartbeat_lost","operator":"gt",
     "threshold":0,"window_sec":300,"severity":"critical"},
   {"name":"high_error_rate","metric":"error_rate","operator":"gt","threshold":0.05,
     "window_sec":300,"severity":"warning"},
   {"name":"p99_latency_high","metric":"p99_latency_ms","operator":"gt","threshold":10000,
     "window_sec":300,"severity":"warning"},
   {"name":"concurrency_saturated","metric":"inflight","operator":"gte","threshold":1,
     "window_sec":60,"severity":"warning"},
   {"name":"task_failure_rate","metric":"task_fail_rate","operator":"gt","threshold":0.10,
     "window_sec":600,"severity":"critical"}]',
   '项目创建时自动创建的默认告警规则'),
  ('retention.default', '{"call_records_days":30,"audit_events_days":365,"tasks_days":7,
     "events_days":30,"logs_days":14,"traces_days":14}',
   '数据保留期默认值')
ON CONFLICT (key) DO NOTHING;

COMMIT;

-- =====================================================================
-- 后续：种子数据脚本（开发环境）
--   见 docs/engineering/local-dev.md §seed 数据
-- =====================================================================
-- <<< END DDL-BASELINE
