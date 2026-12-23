-- =====================================================================
-- AgentVisor DDL 冒烟测试（可复现）
--
-- 用法：
--   docker exec -i <pg-container> psql -U postgres -d agentvisor \
--     -v ON_ERROR_STOP=1 -f - < docs/data/ddl-smoke-test.sql
--
-- 前置：已执行 docs/data/database-ddl.sql（建库脚本）
--
-- 每个用例是一个独立 DO 块，块内捕获异常并输出 PASS/FAIL，
-- 因此单个用例失败不会中断整份脚本。
--
-- 用例编号：T1~T11（行为）+ RLS-1~RLS-9（租户隔离）。
--
-- 注意：RLS 用例必须以 NOSUPERUSER NOBYPASSRLS 角色执行
--       （DDL 中的 visor_app 角色）。超级用户始终绕过 RLS，
--       即使已 FORCE ROW LEVEL SECURITY。
-- =====================================================================

\pset pager off
\echo '=== AgentVisor DDL smoke test ==='

-- ---------------------------------------------------------------------
-- 种子数据
-- ---------------------------------------------------------------------
INSERT INTO tenants (id, name) VALUES
  ('tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'tenant-a'),
  ('tn_NR89F0606G7ATVG2P8PFHTSWCD', 'tenant-b'),
  ('tn_QQQQQQQQQQQQQQQQQQQQQQQQQQ', 'tenant-empty');

INSERT INTO projects (id, tenant_id, name, display_name, owner_id) VALUES
  ('prj_P55QGHHZHXQEWB8M5NDMZNRRF3', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'alpha', 'Alpha', 'user-1'),
  ('prj_KD8FEZHFHKM1JTPFQZG0JFF2EB', 'tn_NR89F0606G7ATVG2P8PFHTSWCD', 'alpha', 'Alpha B', 'user-2');

INSERT INTO environments (id, tenant_id, project_id, name, is_default) VALUES
  ('env_1QKDMEV5GRQADMGDJDYSCXJYMZ', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'prj_P55QGHHZHXQEWB8M5NDMZNRRF3', 'prod', true),
  ('env_R2VX9BFSE75VM6NQXA3Y46XKQ3', 'tn_NR89F0606G7ATVG2P8PFHTSWCD', 'prj_KD8FEZHFHKM1JTPFQZG0JFF2EB', 'prod', true);

INSERT INTO project_members (id, tenant_id, project_id, user_id, role) VALUES
  ('mb_C4VZ1F77ZG29TPBEGFR1RBDS2G', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'prj_P55QGHHZHXQEWB8M5NDMZNRRF3', 'user-1', 'project_owner');

INSERT INTO agents (id, tenant_id, name, display_name, type, created_by) VALUES
  ('agt_1K2P91GHFKZVE0G9F31RQ3HABX', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'review-agent', 'Review Agent', 'llm_agent', 'user-1'),
  ('agt_HSKFHC08X739MC8S3M4SG61SJY', 'tn_NR89F0606G7ATVG2P8PFHTSWCD', 'review-agent', 'Review Agent B', 'llm_agent', 'user-2');

INSERT INTO agent_versions
  (id, tenant_id, agent_id, version, manifest, manifest_hash, created_by) VALUES
  ('agv_XSM4XRNB3Y3W75YNKM3RHZHZ70', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'agt_1K2P91GHFKZVE0G9F31RQ3HABX', '1.0.0', '{}'::jsonb, 'hash-1', 'user-1'),
  ('agv_1HGHZWCSH06EM2ECWTE1RX6QQV', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'agt_1K2P91GHFKZVE0G9F31RQ3HABX', '1.1.0', '{}'::jsonb, 'hash-2', 'user-1');

UPDATE agents SET latest_active_version_id = 'agv_1HGHZWCSH06EM2ECWTE1RX6QQV'
 WHERE id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX';

-- 两个版本同环境共存（灰度前提，C-21 裁决）
INSERT INTO agent_deployments
  (id, tenant_id, project_id, environment_id, agent_id, version_id, status, weight, created_by) VALUES
  ('dep_JB3R43RTP9VHBZJ828N041B2AH', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'prj_P55QGHHZHXQEWB8M5NDMZNRRF3', 'env_1QKDMEV5GRQADMGDJDYSCXJYMZ', 'agt_1K2P91GHFKZVE0G9F31RQ3HABX', 'agv_XSM4XRNB3Y3W75YNKM3RHZHZ70', 'enabled', 80, 'user-1'),
  ('dep_7VHE0B2H6MBC3W3E9Y81J1TS22', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'prj_P55QGHHZHXQEWB8M5NDMZNRRF3', 'env_1QKDMEV5GRQADMGDJDYSCXJYMZ', 'agt_1K2P91GHFKZVE0G9F31RQ3HABX', 'agv_1HGHZWCSH06EM2ECWTE1RX6QQV', 'enabled', 20, 'user-1');

INSERT INTO agent_instances
  (id, tenant_id, agent_id, deployment_id, runtime, health_status) VALUES
  ('inst_H928SGC2STR8RFAP12WRYDNJ7M', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'agt_1K2P91GHFKZVE0G9F31RQ3HABX', 'dep_JB3R43RTP9VHBZJ828N041B2AH', '{}'::jsonb, 'healthy');

-- 依赖边使用独立前缀 adp_（C-61）
INSERT INTO agent_dependencies
  (id, tenant_id, project_id, source_agent_id, target_agent_id, kind, source) VALUES
  ('adp_PTN0QB46C6J92JFTMXWC0Z1PVR', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'prj_P55QGHHZHXQEWB8M5NDMZNRRF3', 'agt_1K2P91GHFKZVE0G9F31RQ3HABX', 'agt_HSKFHC08X739MC8S3M4SG61SJY', 'business_dep', 'manifest');

INSERT INTO alert_rules
  (id, tenant_id, project_id, name, target_type, metric, operator, threshold, window_sec, severity, created_by) VALUES
  ('alr_9ZJ79JZXXD72HPY4Q3380WK0FP', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'prj_P55QGHHZHXQEWB8M5NDMZNRRF3', 'error-rate', 'agent', 'error_rate', 'gt', 0.05, 300, 'warning', 'user-1');

-- 入向凭证（C-15 拆分后的入向表）。
--   bootstrap：租户级自举凭证，**agent_id 必须为空**（它要用来注册该租户的**第一个**智能体）；
--   api_key ：智能体级凭证，**必须挂到某个 agent**。
-- 两条组合约束下沉到库里（DDL 的表级 CHECK），这里用 T9~T11 验证它真的会拒绝。
INSERT INTO agent_credentials_inbound
  (id, tenant_id, agent_id, type, key_hash, key_lookup, key_prefix, scope, created_by, expires_at) VALUES
  ('cred_5RT8WQ2XKM9ZVB3ND6HF7JCS4A', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', NULL, 'bootstrap',
   'argon2id$fake-bootstrap-hash', 'a0a1a2a3a4a5a6a7a8a9aaabacadaeafb0b1b2b3b4b5b6b7b8b9babbbcbdbebf',
   'ak_live_ab12', 'tenant', 'user-1', now() + interval '90 days'),
  ('cred_B3N2WQ7XKM9ZVB3ND6HF7JCS4A', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'agt_1K2P91GHFKZVE0G9F31RQ3HABX', 'api_key',
   'argon2id$fake-agent-hash', 'f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff0f1f2f3f4f5f6f7f8f9fafbfcfdfeff0',
   'ak_live_cd34', 'agent', 'user-1', now() + interval '90 days');

\echo '--- seed ok ---'

-- ---------------------------------------------------------------------
-- 行为用例
-- ---------------------------------------------------------------------

-- T1 灰度：同环境多版本共存（正向断言）
DO $$
DECLARE n BIGINT;
BEGIN
  SELECT count(*) INTO n FROM agent_deployments
   WHERE agent_id = 'agt_1K2P91GHFKZVE0G9F31RQ3HABX' AND status = 'enabled';
  IF n = 2 THEN
    RAISE NOTICE 'PASS  T1: 同环境多版本共存（灰度前提）';
  ELSE
    RAISE NOTICE 'FAIL  T1: 期望 2 条 enabled 部署，实际 %', n;
  END IF;
END $$;

-- T2 同版本重复部署被唯一索引拒绝
DO $$
BEGIN
  INSERT INTO agent_deployments
    (id, tenant_id, project_id, environment_id, agent_id, version_id, status, created_by)
  VALUES
    ('dep_GQKRSRAE8BH1YB9638XEG5603K', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'prj_P55QGHHZHXQEWB8M5NDMZNRRF3', 'env_1QKDMEV5GRQADMGDJDYSCXJYMZ', 'agt_1K2P91GHFKZVE0G9F31RQ3HABX', 'agv_XSM4XRNB3Y3W75YNKM3RHZHZ70', 'enabled', 'user-1');
  RAISE NOTICE 'FAIL  T2: 同版本重复部署未被拒绝';
EXCEPTION
  WHEN unique_violation THEN
    RAISE NOTICE 'PASS  T2: 同版本重复部署被唯一索引拒绝';
END $$;

-- T3 非法 deployment.status 被 CHECK 拒绝（期望态不含 online）
DO $$
BEGIN
  INSERT INTO agent_deployments
    (id, tenant_id, project_id, environment_id, agent_id, version_id, status, created_by)
  VALUES
    ('dep_GQKRSRAE8BH1YB9638XEG5603K', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'prj_P55QGHHZHXQEWB8M5NDMZNRRF3', 'env_1QKDMEV5GRQADMGDJDYSCXJYMZ', 'agt_1K2P91GHFKZVE0G9F31RQ3HABX', 'agv_1HGHZWCSH06EM2ECWTE1RX6QQV', 'online', 'user-1');
  RAISE NOTICE 'FAIL  T3: 非法 status 未被拒绝';
EXCEPTION
  WHEN check_violation THEN
    RAISE NOTICE 'PASS  T3: 非法 deployment.status 被 CHECK 拒绝';
END $$;

-- T4 非法 ID 前缀被 CHECK 拒绝
DO $$
BEGIN
  INSERT INTO agent_dependencies
    (id, tenant_id, project_id, source_agent_id, target_agent_id, kind, source)
  VALUES
    ('xyz_AAAAAAAAAAAAAAAAAAAAAAAAAA', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'prj_P55QGHHZHXQEWB8M5NDMZNRRF3', 'agt_1K2P91GHFKZVE0G9F31RQ3HABX', 'agt_HSKFHC08X739MC8S3M4SG61SJY', 'business_dep', 'manifest');
  RAISE NOTICE 'FAIL  T4: 非法 ID 前缀未被拒绝';
EXCEPTION
  WHEN check_violation THEN
    RAISE NOTICE 'PASS  T4: 非法 ID 前缀被 CHECK 拒绝';
END $$;

-- T5 非法 alert metric 被 CHECK 拒绝
DO $$
BEGIN
  INSERT INTO alert_rules
    (id, tenant_id, project_id, name, target_type, metric, operator, threshold, window_sec, severity, created_by)
  VALUES
    ('alr_9ZJ79JZXXD72HPY4Q3380WK0FP', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'prj_P55QGHHZHXQEWB8M5NDMZNRRF3', 'x', 'agent', 'cpu_usage', 'gt', 1, 60, 'info', 'user-1');
  RAISE NOTICE 'FAIL  T5: 非法 metric 未被拒绝';
EXCEPTION
  WHEN check_violation THEN
    RAISE NOTICE 'PASS  T5: 非法 alert metric 被 CHECK 拒绝';
END $$;

-- T6 不存在的 tenant_id 外键被拒绝
DO $$
BEGIN
  INSERT INTO projects (id, tenant_id, name, owner_id)
  VALUES ('prj_KD8FEZHFHKM1JTPFQZG0JFF2EC', 'tn_ZZZZZZZZZZZZZZZZZZZZZZZZZZ', 'gamma', 'user-1');
  RAISE NOTICE 'FAIL  T6: 不存在的 tenant_id 外键未被拒绝';
EXCEPTION
  WHEN foreign_key_violation THEN
    RAISE NOTICE 'PASS  T6: 跨租户 tenant_id 外键被拒绝';
END $$;

-- T7 依赖边必须使用 adp_ 前缀（dep_ 被拒，C-61）
DO $$
BEGIN
  INSERT INTO agent_dependencies
    (id, tenant_id, project_id, source_agent_id, target_agent_id, kind, source)
  VALUES
    ('dep_GQKRSRAE8BH1YB9638XEG5603K', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'prj_P55QGHHZHXQEWB8M5NDMZNRRF3', 'agt_1K2P91GHFKZVE0G9F31RQ3HABX', 'agt_HSKFHC08X739MC8S3M4SG61SJY', 'business_dep', 'manifest');
  RAISE NOTICE 'FAIL  T7: 依赖边使用 dep_ 前缀未被拒绝';
EXCEPTION
  WHEN check_violation THEN
    RAISE NOTICE 'PASS  T7: 依赖边使用 dep_ 前缀被 CHECK 拒绝（须用 adp_）';
END $$;

-- T8 非法 instance health_status 被 CHECK 拒绝（观测态不含 offline）
DO $$
BEGIN
  INSERT INTO agent_instances (id, tenant_id, agent_id, runtime, health_status)
  VALUES ('inst_H928SGC2STR8RFAP12WRYDNJ7M', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'agt_1K2P91GHFKZVE0G9F31RQ3HABX', '{}'::jsonb, 'offline');
  RAISE NOTICE 'FAIL  T8: 非法 health_status 未被拒绝';
EXCEPTION
  WHEN check_violation THEN
    RAISE NOTICE 'PASS  T8: 非法 instance health_status 被 CHECK 拒绝';
END $$;

-- T9 bootstrap 凭证必须**不挂** agent（它的用途就是注册该租户的**第一个**智能体，
--    那时还不存在 agent 可挂）——表级 CHECK 直接拒绝。
DO $$
BEGIN
  INSERT INTO agent_credentials_inbound
    (id, tenant_id, agent_id, type, key_hash, key_lookup, key_prefix, scope, created_by)
  VALUES
    ('cred_C4P3XR8YLM9ZVB3ND6HF7JCS4A', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', 'agt_1K2P91GHFKZVE0G9F31RQ3HABX', 'bootstrap',
     'argon2id$fake', '111122223333444455556666777788889999aaaabbbbccccddddeeeeffff0000',
     'ak_live_ef56', 'tenant', 'user-1');
  RAISE NOTICE 'FAIL  T9: bootstrap 凭证挂到了 agent 上，未被拒绝';
EXCEPTION
  WHEN check_violation THEN
    RAISE NOTICE 'PASS  T9: bootstrap 凭证带 agent_id 被 CHECK 拒绝（必须为 NULL）';
END $$;

-- T10 api_key 凭证**必须挂**到某个 agent（智能体级凭证没有 agent 归属就无法使用）。
DO $$
BEGIN
  INSERT INTO agent_credentials_inbound
    (id, tenant_id, agent_id, type, key_hash, key_lookup, key_prefix, scope, created_by)
  VALUES
    ('cred_D5Q4YS9ZMN9ZVB3ND6HF7JCS4A', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', NULL, 'api_key',
     'argon2id$fake', '22223333444455556666777788889999aaaabbbbccccddddeeeeffff00001111',
     'ak_live_ef56', 'agent', 'user-1');
  RAISE NOTICE 'FAIL  T10: api_key 凭证没有 agent_id，未被拒绝';
EXCEPTION
  WHEN check_violation THEN
    RAISE NOTICE 'PASS  T10: api_key 凭证缺 agent_id 被 CHECK 拒绝（必须非 NULL）';
END $$;

-- T11 bootstrap 的 scope 必须是 tenant（AS-01 §1.1：bootstrap + tenant 是唯一合法组合）。
DO $$
BEGIN
  INSERT INTO agent_credentials_inbound
    (id, tenant_id, agent_id, type, key_hash, key_lookup, key_prefix, scope, created_by)
  VALUES
    ('cred_E6R5ZT0ANO9ZVB3ND6HF7JCS4A', 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4', NULL, 'bootstrap',
     'argon2id$fake', '3333444455556666777788889999aaaabbbbccccddddeeeeffff000011112222',
     'ak_live_ef56', 'agent', 'user-1');
  RAISE NOTICE 'FAIL  T11: bootstrap 凭证的 scope=agent，未被拒绝';
EXCEPTION
  WHEN check_violation THEN
    RAISE NOTICE 'PASS  T11: bootstrap 凭证 scope=agent 被 CHECK 拒绝（必须是 tenant）';
END $$;

\echo '--- behavioral cases done ---'

-- ---------------------------------------------------------------------
-- RLS 隔离用例
--   必须以 NOSUPERUSER NOBYPASSRLS 角色执行。
--   PostgreSQL 规定：超级用户与带 BYPASSRLS 属性的角色**始终绕过** RLS，
--   即使已 FORCE ROW LEVEL SECURITY。
--   本脚本通过 SET ROLE visor_app 降权到应用角色（该角色由 DDL 创建），
--   以便在同一会话内验证 RLS 真实生效。
-- ---------------------------------------------------------------------
\echo '--- RLS isolation cases ---'

SET ROLE visor_app;

-- RLS-1 空租户看不到任何数据
SET app.tenant_id = 'tn_QQQQQQQQQQQQQQQQQQQQQQQQQQ';
DO $$
DECLARE n BIGINT;
BEGIN
  SELECT count(*) INTO n FROM agents;
  IF n = 0 THEN
    RAISE NOTICE 'PASS  RLS-1: 以空租户身份读 agents 得到 0 行';
  ELSE
    RAISE NOTICE 'FAIL  RLS-1: 以空租户身份读 agents 得到 % 行（RLS 未生效）', n;
  END IF;
END $$;

-- RLS-2 本租户恰好看到自己的 1 条，且 tenant_id 匹配
SET app.tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4';
DO $$
DECLARE n BIGINT; other BIGINT;
BEGIN
  SELECT count(*) INTO n FROM agents;
  SELECT count(*) INTO other FROM agents WHERE tenant_id <> 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4';
  IF n = 1 AND other = 0 THEN
    RAISE NOTICE 'PASS  RLS-2: 以 tenant-a 身份读 agents 只得到自己 1 行';
  ELSE
    RAISE NOTICE 'FAIL  RLS-2: tenant-a 读 agents 得到 % 行，其中 % 行属其他租户', n, other;
  END IF;
END $$;

-- RLS-3 跨租户 INSERT 必须被 RLS 的 WITH CHECK 拒绝
DO $$
DECLARE msg TEXT;
BEGIN
  INSERT INTO agents (id, tenant_id, name, type, created_by)
  VALUES ('agt_AAAAAAAAAAAAAAAAAAAAAAAAAA', 'tn_NR89F0606G7ATVG2P8PFHTSWCD', 'intruder', 'llm_agent', 'attacker');
  RAISE NOTICE 'FAIL  RLS-3: 跨租户 INSERT 未被拦截';
EXCEPTION
  WHEN OTHERS THEN
    msg := SQLERRM;
    IF msg LIKE '%row-level security%' THEN
      RAISE NOTICE 'PASS  RLS-3: 跨租户 INSERT 被 row-level security policy 拒绝';
    ELSE
      RAISE NOTICE 'FAIL  RLS-3: 跨租户 INSERT 被拒绝，但原因不是 RLS（%）', left(msg, 120);
    END IF;
END $$;

-- RLS-4 跨租户 UPDATE：PostgreSQL 对不可见行是**静默过滤**（影响 0 行）而非报错，
--      因此必须切回属主租户视角，断言「目标行未被改动」。
UPDATE agents SET display_name = 'pwned'
 WHERE id = 'agt_HSKFHC08X739MC8S3M4SG61SJY';

SET app.tenant_id = 'tn_NR89F0606G7ATVG2P8PFHTSWCD';
DO $$
DECLARE v TEXT;
BEGIN
  SELECT display_name INTO v FROM agents WHERE id = 'agt_HSKFHC08X739MC8S3M4SG61SJY';
  IF v = 'Review Agent B' THEN
    RAISE NOTICE 'PASS  RLS-4: 跨租户 UPDATE 被静默过滤，目标行未被改动';
  ELSE
    RAISE NOTICE 'FAIL  RLS-4: 跨租户 UPDATE 生效了（display_name=%）', coalesce(v, '<null>');
  END IF;
END $$;

SET app.tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4';

-- RLS-5 跨租户 DELETE：切回属主视角断言目标行仍在
DELETE FROM agents WHERE id = 'agt_HSKFHC08X739MC8S3M4SG61SJY';

SET app.tenant_id = 'tn_NR89F0606G7ATVG2P8PFHTSWCD';
DO $$
DECLARE n BIGINT;
BEGIN
  SELECT count(*) INTO n FROM agents WHERE id = 'agt_HSKFHC08X739MC8S3M4SG61SJY';
  IF n = 1 THEN
    RAISE NOTICE 'PASS  RLS-5: 跨租户 DELETE 被静默过滤，目标行未被删除';
  ELSE
    RAISE NOTICE 'FAIL  RLS-5: 跨租户 DELETE 生效了，属主租户已查不到该行';
  END IF;
END $$;

SET app.tenant_id = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4';

-- RLS-6 认证前置查询（fail-closed）：**未设置租户上下文**时凭证表一行都看不到。
--      这是"未设置上下文 → 静默空集"的兜底语义（C-64）。
RESET app.tenant_id;
DO $$
DECLARE n BIGINT;
BEGIN
  SELECT count(*) INTO n FROM agent_credentials_inbound;
  IF n = 0 THEN
    RAISE NOTICE 'PASS  RLS-6: 未设置租户上下文时读凭证表得到 0 行（fail-closed）';
  ELSE
    RAISE NOTICE 'FAIL  RLS-6: 未设置租户上下文却读到 % 行凭证', n;
  END IF;
END $$;

-- RLS-7 认证前置查询的**唯一例外**（p_agent_credentials_inbound_lookup）：
--      设置 app.key_lookup 后，即使没有租户上下文，也**只**能查到那把 key 那一行。
--      没有这条例外，bootstrap 主体根本没法认证（拿不到 tenant_id）。
SET app.key_lookup = 'a0a1a2a3a4a5a6a7a8a9aaabacadaeafb0b1b2b3b4b5b6b7b8b9babbbcbdbebf';
DO $$
DECLARE n BIGINT; t TEXT;
BEGIN
  SELECT count(*) INTO n FROM agent_credentials_inbound;
  SELECT tenant_id INTO t FROM agent_credentials_inbound
   WHERE key_lookup = current_setting('app.key_lookup', true);
  IF n = 1 AND t = 'tn_HKJ6AZ058QXEZRJ6VZVHNK65B4' THEN
    RAISE NOTICE 'PASS  RLS-7: 按 app.key_lookup 精确命中 1 行，且看不到其他凭证';
  ELSE
    RAISE NOTICE 'FAIL  RLS-7: 按 app.key_lookup 读到 % 行（期望 1 行），tenant=%', n, coalesce(t, '<null>');
  END IF;
END $$;

-- RLS-8 伪造 app.key_lookup 拿不到别人的凭证：条件是"本行的 key_lookup == 调用方
--      刚出示的那把 key 的 HMAC"，猜不出别人的 key 就构造不出匹配的 lookup。
SET app.key_lookup = '9999888877776666555544443333222211110000ffffeeeedddccccbbbbaaaa9999';
DO $$
DECLARE n BIGINT;
BEGIN
  SELECT count(*) INTO n FROM agent_credentials_inbound;
  IF n = 0 THEN
    RAISE NOTICE 'PASS  RLS-8: 伪造的 app.key_lookup 查不到任何凭证';
  ELSE
    RAISE NOTICE 'FAIL  RLS-8: 伪造的 app.key_lookup 读到了 % 行凭证', n;
  END IF;
END $$;

-- RLS-9 认证例外**只对 SELECT 生效**：UPDATE / INSERT / DELETE 仍按 tenant_id 匹配。
--      因此"能反查到凭证"绝不等于"能改凭证"。
SET app.key_lookup = 'a0a1a2a3a4a5a6a7a8a9aaabacadaeafb0b1b2b3b4b5b6b7b8b9babbbcbdbebf';
DO $$
DECLARE n BIGINT;
BEGIN
  UPDATE agent_credentials_inbound SET last_used_at = now()
   WHERE key_lookup = current_setting('app.key_lookup', true);
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN
    RAISE NOTICE 'PASS  RLS-9: 认证例外未泄漏到 UPDATE（命中 0 行）';
  ELSE
    RAISE NOTICE 'FAIL  RLS-9: 认证例外泄漏到 UPDATE，命中 % 行', n;
  END IF;
END $$;

RESET app.key_lookup;

RESET app.tenant_id;
RESET ROLE;
\echo '=== smoke test finished ==='
