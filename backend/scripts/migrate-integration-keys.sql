-- 第三方集成密钥（Integration Key）：面向外部厂商/第三方系统的长效凭据。
--
-- 与应用 Token、开发者密钥的区别：
--   - 应用 Token：app_id + app_secret 换 JWT，权限按服务自身的访问限制判定，粒度粗；
--   - 开发者密钥：全权主体，仅限开发/测试环境，不能发给第三方；
--   - 集成密钥：绑定一个应用（application_id 为授权枢轴），只能调「外部应用访问」模式的服务，
--     可随时吊销、可设过期时间、可被超级管理员随时查看明文。
--
-- 双份存储：
--   - key_hash：SHA-256(hex)，用于请求鉴权的高频路径（查到行 + 常数时间比对）；
--   - key_enc ：AES-256-GCM 密文（复用 utils/encryption.js），仅供超管查看明文与出站注入使用，
--               不参与入站鉴权。
--
-- 可重复执行。
BEGIN;

CREATE TABLE IF NOT EXISTS eadaf.integration_keys (
  key_id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id      UUID NOT NULL REFERENCES eadaf.applications(application_id) ON DELETE CASCADE,
  code                VARCHAR(64)  NOT NULL UNIQUE,
  name                VARCHAR(100) NOT NULL,
  key_hash            CHAR(64)     NOT NULL UNIQUE,
  key_enc             TEXT         NOT NULL,
  key_prefix          VARCHAR(32)  NOT NULL,
  key_suffix          VARCHAR(8)   NOT NULL,
  status              VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE'
                        CHECK (status IN ('ACTIVE', 'DISABLED')),
  is_default          BOOLEAN      NOT NULL DEFAULT FALSE,
  expires_at          TIMESTAMPTZ,
  rate_limit_per_min  INTEGER      NOT NULL DEFAULT 600,
  remark              VARCHAR(255),
  last_used_at        TIMESTAMPTZ,
  last_used_ip        VARCHAR(64),
  last_revealed_at    TIMESTAMPTZ,
  last_revealed_by    UUID,
  created_by          UUID REFERENCES eadaf.users(user_id) ON DELETE SET NULL,
  created_by_name     VARCHAR(100),
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_integration_keys_application
  ON eadaf.integration_keys (application_id);
CREATE INDEX IF NOT EXISTS idx_integration_keys_status
  ON eadaf.integration_keys (status);

-- 每个应用至多一把默认密钥（出站推送与手工测试取这一把）
CREATE UNIQUE INDEX IF NOT EXISTS uq_integration_keys_default
  ON eadaf.integration_keys (application_id)
  WHERE is_default;

COMMENT ON TABLE  eadaf.integration_keys IS '第三方集成密钥（外部厂商凭据；哈希用于鉴权、密文供超管查看明文）';
COMMENT ON COLUMN eadaf.integration_keys.application_id IS '归属应用：授权判定的唯一枢轴';
COMMENT ON COLUMN eadaf.integration_keys.key_hash IS '密钥明文的 SHA-256（十六进制），鉴权用';
COMMENT ON COLUMN eadaf.integration_keys.key_enc IS '密钥明文的 AES-256-GCM 密文，仅供超管查看与出站注入';
COMMENT ON COLUMN eadaf.integration_keys.key_prefix IS '掩码展示前缀';
COMMENT ON COLUMN eadaf.integration_keys.key_suffix IS '掩码展示尾 4 位';
COMMENT ON COLUMN eadaf.integration_keys.is_default IS '该应用的默认密钥；每应用至多一把';

-- 出站推送携带我方集成密钥：绑定应用（多选）+ 请求头名 + 注入模式
ALTER TABLE bizdata.outbound_webhooks
  ADD COLUMN IF NOT EXISTS bound_application_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS key_header_name VARCHAR(64) NOT NULL DEFAULT 'X-API-Key',
  ADD COLUMN IF NOT EXISTS key_auth_mode VARCHAR(24) NOT NULL DEFAULT 'header';

COMMENT ON COLUMN bizdata.outbound_webhooks.bound_application_ids IS '出站携带密钥的绑定应用（多选）';
COMMENT ON COLUMN bizdata.outbound_webhooks.key_header_name IS '集成密钥放置的请求头名';
COMMENT ON COLUMN bizdata.outbound_webhooks.key_auth_mode IS 'header=自定义头；bearer=Authorization Bearer';

-- 运行记录标记非 HTTPS 目标（只警告不拦截）
ALTER TABLE bizdata.outbound_webhook_runs
  ADD COLUMN IF NOT EXISTS insecure BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN bizdata.outbound_webhook_runs.insecure IS '目标地址非 HTTPS（仅标记，不阻断）';

COMMIT;
