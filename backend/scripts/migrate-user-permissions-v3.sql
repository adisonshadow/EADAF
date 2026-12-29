-- 权限 v3（Issue #144）：用户权限开通来源 / 依赖 / 应用权限三张新表 + 菜单/按钮/依赖/初始来源 seed
-- 幂等：全部 CREATE ... IF NOT EXISTS / INSERT ... ON CONFLICT，可重复执行。
-- 旧表/字段保留一个版本用于回滚：permissions.access_restriction、role_permissions、
-- builtin_api_configs、applications.builtin_api_scope / outbound_webhook_scope、
-- bizdata.api_service_permissions。旧数据回填由 scripts/backfill-unified-permissions.js 负责
-- （SQL 只负责结构 + 静态 seed，不搬运旧数据）。
START TRANSACTION;

-- ============================================================================
-- 1. 三张新表
-- ============================================================================
CREATE TABLE IF NOT EXISTS eadaf.user_permission_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_type VARCHAR(32) NOT NULL,
  scope_code VARCHAR(160) NOT NULL,
  subject_type VARCHAR(32) NOT NULL,
  subject_id VARCHAR(160) NOT NULL DEFAULT '',
  include_descendants BOOLEAN NOT NULL DEFAULT false,
  management_scope JSONB,
  created_by UUID,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
COMMENT ON TABLE eadaf.user_permission_grants IS '用户权限开通来源（v3）：scope × subject 多来源并集，无 deny；management_scope 仅管理台能力使用';

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_permission_grants_identity
  ON eadaf.user_permission_grants (
    scope_type, scope_code, subject_type, subject_id, include_descendants,
    COALESCE(management_scope::text, '')
  );
CREATE INDEX IF NOT EXISTS idx_user_permission_grants_scope
  ON eadaf.user_permission_grants (scope_type, scope_code);
CREATE INDEX IF NOT EXISTS idx_user_permission_grants_subject
  ON eadaf.user_permission_grants (subject_type, subject_id);

CREATE TABLE IF NOT EXISTS eadaf.user_permission_dependencies (
  scope_type VARCHAR(32) NOT NULL,
  scope_code VARCHAR(160) NOT NULL,
  required_scope_type VARCHAR(32) NOT NULL,
  required_scope_code VARCHAR(160) NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (scope_type, scope_code, required_scope_type, required_scope_code)
);
COMMENT ON TABLE eadaf.user_permission_dependencies IS '权限项依赖（v3）：UI 权限（MENU/BUTTON）→ 所需平台接口（PLATFORM_API/console:*）；运行时读取此表展开依赖闭包';

CREATE TABLE IF NOT EXISTS eadaf.application_permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id UUID NOT NULL REFERENCES eadaf.applications(application_id) ON DELETE CASCADE,
  scope_type VARCHAR(32) NOT NULL,
  scope_code VARCHAR(160) NOT NULL,
  legacy_exempt BOOLEAN NOT NULL DEFAULT false,
  created_by UUID,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
COMMENT ON TABLE eadaf.application_permissions IS '应用权限（v3）：应用 Token 可调用的 BUSINESS_API / PLATFORM_API / OUTBOUND_WEBHOOK 白名单；legacy_exempt 为遗留高风险授权仅运行不可新增';
CREATE UNIQUE INDEX IF NOT EXISTS uq_application_permissions_key
  ON eadaf.application_permissions (application_id, scope_type, scope_code);
CREATE INDEX IF NOT EXISTS idx_application_permissions_scope
  ON eadaf.application_permissions (scope_type, scope_code);

-- 回填运行记录（供 API 启动时幂等跳过；手动 --force 可重跑）
CREATE TABLE IF NOT EXISTS eadaf.permission_v3_backfill_runs (
  id BIGSERIAL PRIMARY KEY,
  version VARCHAR(32) NOT NULL,
  run_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  summary JSONB
);

-- ============================================================================
-- 2. 菜单补齐（menuTree 中缺失的 MENU 行）
-- ============================================================================
INSERT INTO eadaf.permissions (code, description, resource_type, actions, status)
VALUES
  ('permissions:manage', '权限管理', 'MENU', '["read"]'::jsonb, 'ACTIVE'),
  ('service_provider:manage', '平台应用', 'MENU', '["read"]'::jsonb, 'ACTIVE'),
  ('three_member:manage', '三员', 'MENU', '["read"]'::jsonb, 'ACTIVE')
ON CONFLICT (code) DO UPDATE SET
  description = EXCLUDED.description,
  resource_type = EXCLUDED.resource_type,
  actions = EXCLUDED.actions,
  status = EXCLUDED.status,
  updated_at = CURRENT_TIMESTAMP;

-- ============================================================================
-- 3. 新增 BUTTON 能力权限（应用管理拆权 + 用户权限开通）
--    旧 application:create / application:edit 保留为基础能力定义（不自动迁移历史授权）
-- ============================================================================
INSERT INTO eadaf.permissions (code, description, resource_type, actions, status)
VALUES
  ('permission:grant', '开通/收回权限', 'BUTTON', '["read"]'::jsonb, 'ACTIVE'),
  ('application:delete', '删除应用', 'BUTTON', '["read"]'::jsonb, 'ACTIVE'),
  ('application:credential:manage', '管理应用凭证', 'BUTTON', '["read"]'::jsonb, 'ACTIVE'),
  ('application:sso:manage', '管理应用 SSO', 'BUTTON', '["read"]'::jsonb, 'ACTIVE'),
  ('application:role_binding:manage', '管理应用可绑定角色', 'BUTTON', '["read"]'::jsonb, 'ACTIVE'),
  ('application:permission:read', '查看应用权限', 'BUTTON', '["read"]'::jsonb, 'ACTIVE'),
  ('application:permission:update', '配置应用权限', 'BUTTON', '["read"]'::jsonb, 'ACTIVE'),
  ('application:permission:import', '导入应用权限', 'BUTTON', '["read"]'::jsonb, 'ACTIVE'),
  ('application:permission:export', '导出应用权限', 'BUTTON', '["read"]'::jsonb, 'ACTIVE'),
  ('application:organization:read', '查看应用组织范围', 'BUTTON', '["read"]'::jsonb, 'ACTIVE'),
  ('application:organization:manage', '管理应用组织范围', 'BUTTON', '["read"]'::jsonb, 'ACTIVE'),
  ('application:user_access:manage', '管理应用用户访问影响', 'BUTTON', '["read"]'::jsonb, 'ACTIVE')
ON CONFLICT (code) DO UPDATE SET
  description = EXCLUDED.description,
  resource_type = EXCLUDED.resource_type,
  actions = EXCLUDED.actions,
  status = EXCLUDED.status,
  updated_at = CURRENT_TIMESTAMP;

-- ============================================================================
-- 4. 依赖 seed（UI → PLATFORM_API / console:*；与 services/permissions/dependencies.js 同步）
--    注意：依赖只用于显式开通；旧数据迁移不得用依赖闭包自动扩权。
-- ============================================================================
INSERT INTO eadaf.user_permission_dependencies
  (scope_type, scope_code, required_scope_type, required_scope_code)
VALUES
  ('MENU', 'member_org:manage', 'PLATFORM_API', 'user:account:list'),
  ('MENU', 'member_org:manage', 'PLATFORM_API', 'user:account:get'),
  ('MENU', 'member_org:manage', 'PLATFORM_API', 'organization:department:list'),
  ('MENU', 'member_org:manage', 'PLATFORM_API', 'organization:department:get'),
  ('MENU', 'member_org:manage', 'PLATFORM_API', 'organization:department:tree'),
  ('MENU', 'member_org:manage', 'PLATFORM_API', 'organization:department:members'),
  ('MENU', 'member_org:manage', 'PLATFORM_API', 'authorization:role:list'),
  ('MENU', 'member_org:manage', 'PLATFORM_API', 'authorization:role:get'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:entity:schema'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:entity:list'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:entity:get'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:entity:exists'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:enum:list'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:relation:list'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:scope:list'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:scope:exists'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:scope-doc:list'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:scope-doc:get'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:materialization:status'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:materialization:runs'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:materialization:table_schema'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:materialization:table_rows'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:connection:list'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:metrics:dashboard'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:metrics:list'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:metrics:get'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:metrics:value'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:collection:list'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:collection:get'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:data_standard:list'),
  ('MENU', 'business_data:manage', 'PLATFORM_API', 'bizdata:metadata:tables'),
  ('MENU', 'api_services:manage', 'PLATFORM_API', 'bizdata:collection:list'),
  ('MENU', 'api_services:manage', 'PLATFORM_API', 'bizdata:collection:get'),
  ('MENU', 'api_services:manage', 'PLATFORM_API', 'automation:hook:list'),
  ('MENU', 'api_services:manage', 'PLATFORM_API', 'automation:hook:get'),
  ('MENU', 'api_services:manage', 'PLATFORM_API', 'automation:hook:runs'),
  ('MENU', 'api_services:manage', 'PLATFORM_API', 'automation:hook:event-types'),
  ('MENU', 'service_provider:manage', 'PLATFORM_API', 'console:application:permission:read'),
  ('MENU', 'service_provider:manage', 'PLATFORM_API', 'console:application:organization:read'),
  ('MENU', 'file_storage:manage', 'PLATFORM_API', 'storage:bucket:list'),
  ('MENU', 'file_storage:manage', 'PLATFORM_API', 'storage:object:list'),
  ('MENU', 'file_storage:manage', 'PLATFORM_API', 'storage:object:download'),
  ('MENU', 'file_storage:manage', 'PLATFORM_API', 'storage:object:preview'),
  ('MENU', 'file_storage:manage', 'PLATFORM_API', 'storage:object:crop'),
  ('MENU', 'file_storage:manage', 'PLATFORM_API', 'storage:object:dedup-check'),
  ('MENU', 'file_storage:manage', 'PLATFORM_API', 'storage:object:tus-result'),
  ('MENU', 'ai_management:manage', 'PLATFORM_API', 'ai:provider:list'),
  ('MENU', 'ai_management:manage', 'PLATFORM_API', 'ai:model:list'),
  ('MENU', 'ai_management:manage', 'PLATFORM_API', 'ai:skill:list'),
  ('MENU', 'ai_management:manage', 'PLATFORM_API', 'ai:tool:list'),
  ('MENU', 'ai_management:manage', 'PLATFORM_API', 'ai:request_log:list'),
  ('MENU', 'permissions:manage', 'PLATFORM_API', 'console:authorization:permission_grant:read'),
  ('MENU', 'permissions:manage', 'PLATFORM_API', 'authorization:permission:list'),
  ('MENU', 'permissions:manage', 'PLATFORM_API', 'authorization:permission:get'),
  ('MENU', 'permissions:manage', 'PLATFORM_API', 'authorization:role:list'),
  ('MENU', 'permissions:manage', 'PLATFORM_API', 'authorization:role:get'),
  ('MENU', 'permissions:manage', 'PLATFORM_API', 'user:account:list'),
  ('MENU', 'permissions:manage', 'PLATFORM_API', 'user:account:get'),
  ('MENU', 'permissions:manage', 'PLATFORM_API', 'organization:department:list'),
  ('MENU', 'permissions:manage', 'PLATFORM_API', 'organization:department:tree'),
  ('MENU', 'system:manage', 'PLATFORM_API', 'system:features:get'),
  ('MENU', 'system:manage', 'PLATFORM_API', 'system:backup:list'),
  ('MENU', 'system:manage', 'PLATFORM_API', 'system:operation_log:list'),
  ('MENU', 'system:manage', 'PLATFORM_API', 'system:operation_log:get'),
  ('MENU', 'system:manage', 'PLATFORM_API', 'system:health:get'),
  ('MENU', 'system:manage', 'PLATFORM_API', 'system:three_member_approval:list'),
  ('MENU', 'app_deployment:manage', 'PLATFORM_API', 'system:app_deployment:status'),
  ('MENU', 'app_deployment:manage', 'PLATFORM_API', 'system:app_deployment:job_list'),
  ('MENU', 'app_deployment:manage', 'PLATFORM_API', 'system:app_deployment:job_get'),
  ('MENU', 'app_deployment:manage', 'PLATFORM_API', 'system:app_deployment:job_log'),
  ('MENU', 'app_deployment:manage', 'PLATFORM_API', 'system:app_deployment:job_stream'),
  ('MENU', 'three_member:manage', 'PLATFORM_API', 'system:three_member_approval:list'),
  ('MENU', 'three_member:manage', 'PLATFORM_API', 'system:operation_log:list'),
  ('MENU', 'three_member:manage', 'PLATFORM_API', 'system:operation_log:get'),
  ('MENU', 'three_member:manage', 'PLATFORM_API', 'system:health:get'),
  ('BUTTON', 'member:create', 'PLATFORM_API', 'user:account:create'),
  ('BUTTON', 'member:edit', 'PLATFORM_API', 'user:account:update'),
  ('BUTTON', 'member:delete', 'PLATFORM_API', 'user:account:delete'),
  ('BUTTON', 'member:assign_role', 'PLATFORM_API', 'user:account:assign_roles'),
  ('BUTTON', 'permission:create', 'PLATFORM_API', 'authorization:permission:create'),
  ('BUTTON', 'permission:edit', 'PLATFORM_API', 'authorization:permission:update'),
  ('BUTTON', 'permission:delete', 'PLATFORM_API', 'authorization:permission:delete'),
  ('BUTTON', 'permission:grant', 'PLATFORM_API', 'console:authorization:permission_grant:read'),
  ('BUTTON', 'permission:grant', 'PLATFORM_API', 'console:authorization:permission_grant:update'),
  ('BUTTON', 'application:create', 'PLATFORM_API', 'console:application:create'),
  ('BUTTON', 'application:edit', 'PLATFORM_API', 'console:application:edit'),
  ('BUTTON', 'application:delete', 'PLATFORM_API', 'console:application:delete'),
  ('BUTTON', 'application:credential:manage', 'PLATFORM_API', 'console:application:credential'),
  ('BUTTON', 'application:sso:manage', 'PLATFORM_API', 'console:application:sso'),
  ('BUTTON', 'application:role_binding:manage', 'PLATFORM_API', 'console:application:role_binding'),
  ('BUTTON', 'application:permission:read', 'PLATFORM_API', 'console:application:permission:read'),
  ('BUTTON', 'application:permission:update', 'PLATFORM_API', 'console:application:permission:update'),
  ('BUTTON', 'application:permission:import', 'PLATFORM_API', 'console:application:permission:import'),
  ('BUTTON', 'application:permission:export', 'PLATFORM_API', 'console:application:permission:export'),
  ('BUTTON', 'application:organization:read', 'PLATFORM_API', 'console:application:organization:read'),
  ('BUTTON', 'application:organization:manage', 'PLATFORM_API', 'console:application:organization:manage'),
  ('BUTTON', 'application:user_access:manage', 'PLATFORM_API', 'console:application:user_access'),
  ('BUTTON', 'storage:bucket:manage', 'PLATFORM_API', 'storage:bucket:create'),
  ('BUTTON', 'storage:bucket:manage', 'PLATFORM_API', 'storage:bucket:update'),
  ('BUTTON', 'storage:bucket:manage', 'PLATFORM_API', 'storage:bucket:delete'),
  ('BUTTON', 'storage:browser:read', 'PLATFORM_API', 'storage:object:list'),
  ('BUTTON', 'storage:browser:read', 'PLATFORM_API', 'storage:object:download'),
  ('BUTTON', 'storage:browser:read', 'PLATFORM_API', 'storage:object:preview'),
  ('BUTTON', 'storage:browser:read', 'PLATFORM_API', 'storage:object:crop'),
  ('BUTTON', 'storage:browser:read', 'PLATFORM_API', 'storage:object:dedup-check'),
  ('BUTTON', 'storage:browser:read', 'PLATFORM_API', 'storage:object:tus-result'),
  ('BUTTON', 'bizdata:entity:create', 'PLATFORM_API', 'bizdata:entity:create'),
  ('BUTTON', 'bizdata:entity:edit', 'PLATFORM_API', 'bizdata:entity:update'),
  ('BUTTON', 'bizdata:entity:edit', 'PLATFORM_API', 'bizdata:entity:save_fields'),
  ('BUTTON', 'bizdata:entity:delete', 'PLATFORM_API', 'bizdata:entity:delete'),
  ('BUTTON', 'bizdata:materialize:execute', 'PLATFORM_API', 'bizdata:materialization:preview'),
  ('BUTTON', 'bizdata:materialize:execute', 'PLATFORM_API', 'bizdata:materialization:execute'),
  ('BUTTON', 'business_data:metrics:view', 'PLATFORM_API', 'bizdata:metrics:list'),
  ('BUTTON', 'business_data:metrics:view', 'PLATFORM_API', 'bizdata:metrics:get'),
  ('BUTTON', 'business_data:metrics:view', 'PLATFORM_API', 'bizdata:metrics:value'),
  ('BUTTON', 'business_data:metrics:view', 'PLATFORM_API', 'bizdata:metrics:dashboard'),
  ('BUTTON', 'business_data:metrics:manage', 'PLATFORM_API', 'bizdata:metrics:create'),
  ('BUTTON', 'business_data:metrics:manage', 'PLATFORM_API', 'bizdata:metrics:update'),
  ('BUTTON', 'business_data:metrics:manage', 'PLATFORM_API', 'bizdata:metrics:delete'),
  ('BUTTON', 'business_data:metrics:execute', 'PLATFORM_API', 'bizdata:metrics:execute'),
  ('BUTTON', 'business_data:data_standards:manage', 'PLATFORM_API', 'bizdata:data_standard:list'),
  ('BUTTON', 'business_data:data_standards:manage', 'PLATFORM_API', 'bizdata:data_standard:create'),
  ('BUTTON', 'business_data:data_standards:manage', 'PLATFORM_API', 'bizdata:metadata:tables'),
  ('BUTTON', 'business_data:data_standards:manage', 'PLATFORM_API', 'bizdata:metadata:upsert_table'),
  ('BUTTON', 'business_data:metadata:manage', 'PLATFORM_API', 'bizdata:metadata:tables'),
  ('BUTTON', 'business_data:metadata:manage', 'PLATFORM_API', 'bizdata:metadata:upsert_table'),
  ('BUTTON', 'business_data:collection_pipeline:read', 'PLATFORM_API', 'bizdata:collection:list'),
  ('BUTTON', 'business_data:collection_pipeline:read', 'PLATFORM_API', 'bizdata:collection:get'),
  ('BUTTON', 'business_data:collection_pipeline:manage', 'PLATFORM_API', 'bizdata:collection:create'),
  ('BUTTON', 'business_data:collection_pipeline:manage', 'PLATFORM_API', 'bizdata:collection:update'),
  ('BUTTON', 'business_data:collection_pipeline:manage', 'PLATFORM_API', 'bizdata:collection:delete'),
  ('BUTTON', 'business_data:collection_pipeline:manage', 'PLATFORM_API', 'bizdata:collection:publish'),
  ('BUTTON', 'system:settings:manage', 'PLATFORM_API', 'system:features:get'),
  ('BUTTON', 'system:settings:manage', 'PLATFORM_API', 'system:features:update'),
  ('BUTTON', 'aibase:provider:manage', 'PLATFORM_API', 'ai:provider:list'),
  ('BUTTON', 'aibase:provider:manage', 'PLATFORM_API', 'ai:provider:get'),
  ('BUTTON', 'aibase:provider:manage', 'PLATFORM_API', 'ai:provider:create'),
  ('BUTTON', 'aibase:provider:manage', 'PLATFORM_API', 'ai:provider:update'),
  ('BUTTON', 'aibase:provider:manage', 'PLATFORM_API', 'ai:provider:delete'),
  ('BUTTON', 'aibase:model:manage', 'PLATFORM_API', 'ai:model:list'),
  ('BUTTON', 'aibase:model:manage', 'PLATFORM_API', 'ai:model:get'),
  ('BUTTON', 'aibase:model:manage', 'PLATFORM_API', 'ai:model:create'),
  ('BUTTON', 'aibase:model:manage', 'PLATFORM_API', 'ai:model:update'),
  ('BUTTON', 'aibase:model:manage', 'PLATFORM_API', 'ai:model:delete'),
  ('BUTTON', 'aibase:tool:manage', 'PLATFORM_API', 'ai:tool:list'),
  ('BUTTON', 'aibase:tool:manage', 'PLATFORM_API', 'ai:tool:create'),
  ('BUTTON', 'aibase:skill:manage', 'PLATFORM_API', 'ai:skill:list'),
  ('BUTTON', 'aibase:skill:manage', 'PLATFORM_API', 'ai:skill:create')
ON CONFLICT (scope_type, scope_code, required_scope_type, required_scope_code) DO NOTHING;

-- ============================================================================
-- 5. 初始开通来源（duty）
--    - 缺失菜单码：permissions:manage → system_admin/security_admin；
--      three_member:manage → security_admin/auditor；service_provider:manage 不写显式来源；
--    - 额外保留既有管理员入口：member_org:manage → system_admin/security_admin，
--      system:manage → system_admin/security_admin/auditor（旧模型下这些职责本就有对应读写接口，
--      避免迁移后管理员看不到 IAM / 系统运维菜单）；
--    - 新增 UI 操作 permission:grant → system_admin（旧策略「system_admin 可写、security_admin 只读」）；
--    - console 读写 scopes：read → system_admin/security_admin；update → system_admin；
--    - 其余 application console scopes 初始不授予（仅超管 bypass，可由超管开通）。
-- ============================================================================
INSERT INTO eadaf.user_permission_grants
  (scope_type, scope_code, subject_type, subject_id, include_descendants, management_scope)
VALUES
  ('MENU', 'permissions:manage', 'duty', 'system_admin', false, NULL),
  ('MENU', 'permissions:manage', 'duty', 'security_admin', false, NULL),
  ('MENU', 'three_member:manage', 'duty', 'security_admin', false, NULL),
  ('MENU', 'three_member:manage', 'duty', 'auditor', false, NULL),
  ('MENU', 'member_org:manage', 'duty', 'system_admin', false, NULL),
  ('MENU', 'member_org:manage', 'duty', 'security_admin', false, NULL),
  ('MENU', 'system:manage', 'duty', 'system_admin', false, NULL),
  ('MENU', 'system:manage', 'duty', 'security_admin', false, NULL),
  ('MENU', 'system:manage', 'duty', 'auditor', false, NULL),
  ('BUTTON', 'permission:grant', 'duty', 'system_admin', false, NULL),
  ('PLATFORM_API', 'console:authorization:permission_grant:read', 'duty', 'system_admin', false, NULL),
  ('PLATFORM_API', 'console:authorization:permission_grant:read', 'duty', 'security_admin', false, NULL),
  ('PLATFORM_API', 'console:authorization:permission_grant:update', 'duty', 'system_admin', false, NULL)
ON CONFLICT DO NOTHING;

COMMIT;
