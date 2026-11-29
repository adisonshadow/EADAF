-- 组织（部门）支持「临时组」：
--   is_temporary=true 时必须设置 expires_at；到期后组织绑定的角色不再被成员继承。
-- 幂等：可重复执行（init-db 与升级包都会跑这一组增量迁移）。

ALTER TABLE eadaf.departments
    ADD COLUMN IF NOT EXISTS is_temporary BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

COMMENT ON COLUMN eadaf.departments.is_temporary IS '是否临时组：为 true 时必须有 expires_at，到期后绑定角色失效';
COMMENT ON COLUMN eadaf.departments.expires_at IS '临时组过期时间；非临时组为 NULL';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_departments_temporary_expiry'
    ) THEN
        ALTER TABLE eadaf.departments
            ADD CONSTRAINT chk_departments_temporary_expiry
            CHECK (is_temporary = FALSE OR expires_at IS NOT NULL);
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_departments_temporary_expiry
    ON eadaf.departments (expires_at)
    WHERE is_temporary AND deleted_at IS NULL;
