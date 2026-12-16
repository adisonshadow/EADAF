-- 三员只读：安全保密管理员在「身份与权限」「系统运维」只读。
-- 把旧默认值（system_admin + security_admin / 仅 security_admin）改成 system_admin；
-- 只改仍是旧默认值的记录，管理员自定义过的访问限制保持不动。可重复执行。

START TRANSACTION;

-- 用户 / 组织 / 系统开关 / 备份：旧默认允许两类三员，写操作收口到系统管理员
UPDATE eadaf.builtin_api_configs
SET access_restriction = '{"mode":"duty","duties":["system_admin"]}'::jsonb,
    updated_at = CURRENT_TIMESTAMP
WHERE code IN (
    'user:account:assign_roles',
    'user:account:create',
    'user:account:delete',
    'user:account:restore',
    'user:account:update',
    'user:account:update_status',
    'organization:department:assign_roles',
    'organization:department:create',
    'organization:department:delete',
    'organization:department:update',
    'system:features:update',
    'system:backup:run'
  )
  AND access_restriction = '{"mode":"duty","duties":["system_admin","security_admin"]}'::jsonb;

-- 角色 / 权限写操作：旧默认只有安全保密管理员，改为系统管理员
UPDATE eadaf.builtin_api_configs
SET access_restriction = '{"mode":"duty","duties":["system_admin"]}'::jsonb,
    updated_at = CURRENT_TIMESTAMP
WHERE code IN (
    'authorization:permission:create',
    'authorization:permission:delete',
    'authorization:permission:update',
    'authorization:role:assign_permissions',
    'authorization:role:create',
    'authorization:role:delete',
    'authorization:role:update',
    'authorization:role:update_permissions'
  )
  AND access_restriction = '{"mode":"duty","duties":["security_admin"]}'::jsonb;

-- 角色 / 权限查看：安全保密管理员保留查看，系统管理员也要能进页面
UPDATE eadaf.builtin_api_configs
SET access_restriction = '{"mode":"duty","duties":["system_admin","security_admin"]}'::jsonb,
    updated_at = CURRENT_TIMESTAMP
WHERE code IN (
    'authorization:permission:get',
    'authorization:permission:list'
  )
  AND access_restriction = '{"mode":"duty","duties":["security_admin"]}'::jsonb;

COMMIT;
