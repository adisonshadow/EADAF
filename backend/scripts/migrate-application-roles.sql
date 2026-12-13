-- 应用可绑定角色：业务应用（如 PCS）只能把自己绑定的角色分配给用户。
-- 可重复执行。
CREATE TABLE IF NOT EXISTS eadaf.application_roles (
  application_id UUID NOT NULL REFERENCES eadaf.applications(application_id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES eadaf.roles(role_id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (application_id, role_id)
);

CREATE INDEX IF NOT EXISTS idx_application_roles_role
  ON eadaf.application_roles(role_id);

COMMENT ON TABLE eadaf.application_roles IS '应用可绑定角色：应用侧创建/编辑用户时只能从这些角色中选择';
