-- PCS 默认角色与能力：
--   pcs:admin / pcs:quality / pcs:operator / pcs:viewer
-- 并给它们一个最小的 pcs:access 权限，避免 EADAF「角色没有任何权限」拒绝创建用户。
-- 最后把角色绑定到 NAILIPCS 应用（应用侧用户管理只能看到这些角色）。
-- 可重复执行；已有同 code 角色保留原配置。
INSERT INTO eadaf.permissions (code, description, resource_type, actions, status)
VALUES ('pcs:access', 'PCS 业务应用访问', 'MENU', '["read"]'::jsonb, 'ACTIVE')
ON CONFLICT (code) DO NOTHING;

INSERT INTO eadaf.roles (role_name, code, description, status)
SELECT v.role_name, v.code, v.description, 'ACTIVE'
FROM (VALUES
  ('PCS 生产管理员', 'pcs:admin', 'PCS 生产管理：全部写操作'),
  ('PCS 质量管理员', 'pcs:quality', 'PCS 质量复核、重制、质量门'),
  ('PCS 生产操作员', 'pcs:operator', 'PCS 上线、暂停、过站、交接班'),
  ('PCS 只读观察员', 'pcs:viewer', 'PCS 只读查看生产情况')
) AS v(role_name, code, description)
WHERE NOT EXISTS (
  SELECT 1 FROM eadaf.roles r WHERE r.code = v.code
);

INSERT INTO eadaf.role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM eadaf.roles r
CROSS JOIN eadaf.permissions p
WHERE r.code IN ('pcs:admin', 'pcs:quality', 'pcs:operator', 'pcs:viewer')
  AND p.code = 'pcs:access'
ON CONFLICT DO NOTHING;

INSERT INTO eadaf.application_roles (application_id, role_id)
SELECT a.application_id, r.role_id
FROM eadaf.applications a
CROSS JOIN eadaf.roles r
WHERE a.code = 'NAILIPCS'
  AND r.code IN ('pcs:admin', 'pcs:quality', 'pcs:operator', 'pcs:viewer')
ON CONFLICT DO NOTHING;
