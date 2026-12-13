-- 组织类型：BUSINESS 普通组织 / OBSERVER 观察者组织。
-- 观察者组织在业务应用（如 PCS）中只展示该组织这一层：
--   - 不展示下级组织明细
--   - 不展示该组织及下级的人员明细
--   - 不允许编辑 / 新增下级
-- 可重复执行；兼容「列已被启动自愈加上但无默认值」的旧库。
ALTER TABLE eadaf.departments
  ADD COLUMN IF NOT EXISTS department_type VARCHAR(20);

UPDATE eadaf.departments
SET department_type = 'BUSINESS'
WHERE department_type IS NULL OR department_type = '';

ALTER TABLE eadaf.departments
  ALTER COLUMN department_type SET DEFAULT 'BUSINESS',
  ALTER COLUMN department_type SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_departments_department_type'
      AND conrelid = 'eadaf.departments'::regclass
  ) THEN
    ALTER TABLE eadaf.departments
      ADD CONSTRAINT chk_departments_department_type
      CHECK (department_type IN ('BUSINESS', 'OBSERVER'));
  END IF;
END $$;

COMMENT ON COLUMN eadaf.departments.department_type IS '组织类型：BUSINESS 普通组织 / OBSERVER 观察者组织';
