-- 应用外部接口：应用自建/托管、但在「应用 API 文档」里统一披露的接口。
-- 例如 BFF 对外提供的集成接口——平台无法自动发现它们，只能由管理员登记。
-- 可重复执行。
BEGIN;

CREATE TABLE IF NOT EXISTS bizdata.application_external_apis (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id   UUID NOT NULL REFERENCES eadaf.applications(application_id) ON DELETE CASCADE,
  method           VARCHAR(10)  NOT NULL,
  path             VARCHAR(512) NOT NULL,
  base_url         VARCHAR(512) NOT NULL,
  summary          VARCHAR(200) NOT NULL,
  description      TEXT,
  auth_type        VARCHAR(24)  NOT NULL DEFAULT 'integration_key'
                     CHECK (auth_type IN ('integration_key', 'bearer', 'none')),
  auth_note        VARCHAR(500),
  tags             JSONB        NOT NULL DEFAULT '[]'::jsonb,
  request_schema   JSONB,
  response_schema  JSONB,
  request_example  JSONB,
  response_example JSONB,
  status           VARCHAR(16)  NOT NULL DEFAULT 'enabled'
                     CHECK (status IN ('enabled', 'disabled')),
  sort_order       INTEGER      NOT NULL DEFAULT 0,
  created_by       UUID REFERENCES eadaf.users(user_id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (application_id, method, path)
);

CREATE INDEX IF NOT EXISTS idx_app_external_apis_application
  ON bizdata.application_external_apis (application_id);
CREATE INDEX IF NOT EXISTS idx_app_external_apis_status
  ON bizdata.application_external_apis (status);

COMMENT ON TABLE bizdata.application_external_apis IS '应用自建/托管的外部接口登记（用于应用 API 文档）';
COMMENT ON COLUMN bizdata.application_external_apis.path IS '接口路径，须以 / 开头，path 参数用 {name}';
COMMENT ON COLUMN bizdata.application_external_apis.base_url IS '对外服务地址，如 https://api.example.com';
COMMENT ON COLUMN bizdata.application_external_apis.auth_type IS 'integration_key=第三方集成密钥；bearer=固定 token；none=公开';
COMMENT ON COLUMN bizdata.application_external_apis.status IS 'enabled=在文档中展示；disabled=不展示';

COMMIT;
