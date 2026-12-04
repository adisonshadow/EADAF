-- 开发者密钥（Developer Secret）：面向开发/测试环境、供 AI Agent 或脚本直接当 Bearer 使用的长期凭据。
-- 明文不落库，只存 SHA-256 与前缀；可随时禁用/删除，总开关在 system_features。
-- 可重复执行。

BEGIN;

CREATE TABLE IF NOT EXISTS eadaf.developer_secrets (
  secret_id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name            VARCHAR(100) NOT NULL,
  secret_hash     VARCHAR(64)  NOT NULL UNIQUE,
  secret_prefix   VARCHAR(32)  NOT NULL,
  status          VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE'
                    CHECK (status IN ('ACTIVE', 'DISABLED')),
  created_by      UUID REFERENCES eadaf.users(user_id) ON DELETE CASCADE,
  created_by_name VARCHAR(100),
  last_used_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_developer_secrets_status
  ON eadaf.developer_secrets (status);
CREATE INDEX IF NOT EXISTS idx_developer_secrets_created_at
  ON eadaf.developer_secrets (created_at DESC);

COMMENT ON TABLE  eadaf.developer_secrets IS '开发者密钥（开发/测试环境 API 全权凭据；明文不落库）';
COMMENT ON COLUMN eadaf.developer_secrets.secret_hash IS '密钥明文的 SHA-256（十六进制）';
COMMENT ON COLUMN eadaf.developer_secrets.secret_prefix IS '可展示前缀，用于识别是哪一把';
COMMENT ON COLUMN eadaf.developer_secrets.status IS 'ACTIVE-可用, DISABLED-已禁用';

-- 操作日志新增操作者类型：DEVELOPER_SECRET。
-- 旧库的 CHECK 约束是内联生成的，名字可能不同：先按定义找到并删除，再统一补一条命名约束。
DO $$
DECLARE
  con RECORD;
BEGIN
  FOR con IN
    SELECT c.conname
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = 'eadaf'
       AND t.relname = 'operation_logs'
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%operator_type%'
  LOOP
    EXECUTE format('ALTER TABLE eadaf.operation_logs DROP CONSTRAINT %I', con.conname);
  END LOOP;

  ALTER TABLE eadaf.operation_logs
    ADD CONSTRAINT operation_logs_operator_type_check
    CHECK (operator_type IN ('USER', 'APPLICATION', 'SYSTEM', 'ANONYMOUS', 'DEVELOPER_SECRET'));
END $$;

COMMIT;
