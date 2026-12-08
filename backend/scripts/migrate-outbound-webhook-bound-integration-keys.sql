-- 出站推送（推送外部）携带的集成密钥：从「绑定平台应用 → 取其默认密钥」
-- 改为直接绑定外部应用（集成密钥 key_id）。
--
-- - 新增 bound_integration_key_ids（JSONB，默认空数组）；
-- - 历史数据把 bound_application_ids 里的平台应用映射为其集成密钥（取全部有效密钥，
--   运行时按绑定顺序取第一把可用密钥）。
--
-- 幂等：ADD COLUMN IF NOT EXISTS；回填只处理新列为 NULL / 空数组的记录，
-- 兼容列由模型同步（sync alter）补出来时没有 DEFAULT/NOT NULL 的情况。

ALTER TABLE bizdata.outbound_webhooks
  ADD COLUMN IF NOT EXISTS bound_integration_key_ids JSONB;

UPDATE bizdata.outbound_webhooks
SET bound_integration_key_ids = '[]'::jsonb
WHERE bound_integration_key_ids IS NULL;

ALTER TABLE bizdata.outbound_webhooks
  ALTER COLUMN bound_integration_key_ids SET DEFAULT '[]'::jsonb;

UPDATE bizdata.outbound_webhooks w
SET bound_integration_key_ids = sub.ids
FROM (
  SELECT w2.id,
         jsonb_agg(DISTINCT k.key_id) AS ids
  FROM bizdata.outbound_webhooks w2
  JOIN LATERAL jsonb_array_elements_text(w2.bound_application_ids) AS t(app_id) ON TRUE
  JOIN eadaf.integration_keys k ON k.application_id::text = t.app_id
  WHERE jsonb_array_length(w2.bound_application_ids) > 0
  GROUP BY w2.id
) sub
WHERE w.id = sub.id
  AND jsonb_array_length(w.bound_integration_key_ids) = 0;

ALTER TABLE bizdata.outbound_webhooks
  ALTER COLUMN bound_integration_key_ids SET NOT NULL;
