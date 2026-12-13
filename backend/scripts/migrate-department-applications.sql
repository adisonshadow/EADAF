-- 组织（部门）↔ 平台应用 绑定关系。可重复执行。
-- 语义：组织可绑定多个平台应用；绑定后只有该组织（含下级部门）成员可 SSO 进入该应用，
-- 超级管理员不受限制；应用令牌（应用自身鉴权）不受组织限制影响。
CREATE TABLE IF NOT EXISTS eadaf.department_applications (
  department_id UUID NOT NULL REFERENCES eadaf.departments(department_id) ON DELETE CASCADE,
  application_id UUID NOT NULL REFERENCES eadaf.applications(application_id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (department_id, application_id)
);

CREATE INDEX IF NOT EXISTS idx_department_applications_application
  ON eadaf.department_applications(application_id);

COMMENT ON TABLE eadaf.department_applications IS '组织绑定的平台应用：绑定后仅该组织（含下级）成员可 SSO 进入，超级管理员不受限';
