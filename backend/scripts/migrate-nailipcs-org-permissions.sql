-- 奈丽 PCS 管理端「组织 / 用户 / 角色 / 权限」需要：
--   1) organization:department:tree    读取绑定到本应用的组织树
--   2) organization:department:update  编辑组织名称 / 状态 / 上级组织
--   3) organization:department:create  在组织下新增下一级部门 / 小组
--   4) user:account:list / create / get / update / assign_roles  PCS 用户管理
--   5) authorization:role:list  读取角色（PCS 只展示应用绑定角色）
-- 只给 NAILIPCS 应用追加缺失的 builtin API code，保留已有授权；可重复执行。
UPDATE eadaf.applications a
SET builtin_api_scope = jsonb_set(
  COALESCE(a.builtin_api_scope, '{}'::jsonb),
  '{permissionCodes}',
  (
    SELECT jsonb_agg(code ORDER BY code)
    FROM (
      SELECT DISTINCT code
      FROM (
        SELECT jsonb_array_elements_text(
          COALESCE(a.builtin_api_scope -> 'permissionCodes', '[]'::jsonb)
        ) AS code
        UNION
        SELECT 'organization:department:tree'
        UNION
        SELECT 'organization:department:update'
        UNION
        SELECT 'organization:department:create'
        UNION
        SELECT 'user:account:list'
        UNION
        SELECT 'user:account:create'
        UNION
        SELECT 'user:account:get'
        UNION
        SELECT 'user:account:update'
        UNION
        SELECT 'user:account:assign_roles'
        UNION
        SELECT 'authorization:role:list'
      ) merged
      WHERE code IS NOT NULL AND code <> ''
    ) deduped
  )
)
WHERE a.code = 'NAILIPCS';
