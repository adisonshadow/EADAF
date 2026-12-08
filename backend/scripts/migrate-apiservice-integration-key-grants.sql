-- API 服务「对外访问」拆成两个多选：
--   grant_type = 'application'       → 允许的 EADAF 平台应用（application_id）
--   grant_type = 'integration_key'   → 允许的第三方应用（集成密钥 key_id）
--
-- 表结构不变（仍复用 bizdata.api_service_permissions），只需放开 grant_type 的约束。
-- 幂等：先删后加，重复执行无副作用。

ALTER TABLE bizdata.api_service_permissions
  DROP CONSTRAINT IF EXISTS api_service_permissions_grant_type_check;

ALTER TABLE bizdata.api_service_permissions
  ADD CONSTRAINT api_service_permissions_grant_type_check
  CHECK (grant_type::text = ANY (ARRAY['department'::text, 'role'::text, 'application'::text, 'integration_key'::text]));
