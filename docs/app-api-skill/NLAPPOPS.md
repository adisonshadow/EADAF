# 奈丽运营管理平台（NLAPPOPS）业务 API 手册

> 生成时间 `2026-12-10T20:36:04.912Z`，来源 `GET /api/v1/applications-public/NLAPPOPS/api-catalog`（应用 ID `28452aa9-d8b2-487e-9881-ceb943d5273c`）。
> 本文件由 `backend/scripts/gen-app-business-api-skill.js` 生成：API 服务有变动就重跑脚本，**不要手改**（人工口径写在 notes 里）。

## 0. 四条铁律（先看这里，能省掉大部分试错）

1. **数据只有一个来源**：平台已发布的业务数据 API，前缀 `/api/v1/data/`。调用时**只写相对路径**，例如 `/api/v1/data/NLAPP/account/AddressDeleteOne?limit=5`。`http_request` 会自动把相对路径指向当前平台，并带上**当前登录用户**的身份；不要自己拼 `Authorization`。
2. **不要猜地址**：`localhost` / `127.0.0.1` / `192.168.x` / 其它端口、少了 `v1` 的 `/api/...`、`/api/v1/bizdata`、`/api/v1/business-data`、复数或驼峰路径（如 `/YS/orders`）、`/public/applications/...`（那是给人看的文档网页，不是接口）、GraphQL、直连数据库 —— 一律不要试。写成**绝对地址**（`http://host:29526/...`）反而不会带身份，只会拿到 401。
3. **服务只有下表这 187 个**，路径逐字照抄；表里没有的实体 / 接口一律不存在。
4. **判读响应**：`code === 200` 才有 `data`。列表 → `data.items` + `data.pagination`；单条 → `data.item`。HTTP 200 但 `code !== 200` 也算失败（典型：字段名写错）。

## 1. 服务总览

| 服务 | routePath（接在 `/api/v1/data/` 之后） | 记录字段 |
| --- | --- | --- |
| 收货地址-deleteOne | `NLAPP/account/AddressDeleteOne` | `user_id` `receiver` `phone` `province` `city` `district` `detail` `is_default` `added_at` |
| 收货地址-find | `NLAPP/account/AddressFind` | `user_id` `receiver` `phone` `province` `city` `district` `detail` `is_default` `added_at` |
| 收货地址-findById | `NLAPP/account/AddressFindById` | `user_id` `receiver` `phone` `province` `city` `district` `detail` `is_default` `added_at` |
| 收货地址-insertOne | `NLAPP/account/AddressInsertOne` | `user_id` `receiver` `phone` `province` `city` `district` `detail` `is_default` `added_at` |
| 收货地址-updateOne | `NLAPP/account/AddressUpdateOne` | `user_id` `receiver` `phone` `province` `city` `district` `detail` `is_default` `added_at` |
| 十指档案-find | `NLAPP/account/NailProfileFind` | `user_id` `status` `device_type` `synced_at` `fingers_text` |
| 十指档案-findOne | `NLAPP/account/NailProfileFindOne` | `user_id` `status` `device_type` `synced_at` `fingers_text` |
| 十指档案-insertOne | `NLAPP/account/NailProfileInsertOne` | `user_id` `status` `device_type` `synced_at` `fingers_text` |
| 十指档案-updateOne | `NLAPP/account/NailProfileUpdateOne` | `user_id` `status` `device_type` `synced_at` `fingers_text` |
| 用户-find | `NLAPP/account/UserFind` | `openid` `status` `unionid` `phone` `nickname` `avatar_object_id` `level_code` `growth_value` `points_balance` `coins_balance` `invite_code` `invited_by_user_id` `joined_at` `last_login_at` |
| 用户-findById | `NLAPP/account/UserFindById` | `openid` `status` `unionid` `phone` `nickname` `avatar_object_id` `level_code` `growth_value` `points_balance` `coins_balance` `invite_code` `invited_by_user_id` `joined_at` `last_login_at` |
| 用户-findOne | `NLAPP/account/UserFindOne` | `openid` `status` `unionid` `phone` `nickname` `avatar_object_id` `level_code` `growth_value` `points_balance` `coins_balance` `invite_code` `invited_by_user_id` `joined_at` `last_login_at` |
| 用户-insertOne | `NLAPP/account/UserInsertOne` | `openid` `status` `unionid` `phone` `nickname` `avatar_object_id` `level_code` `growth_value` `points_balance` `coins_balance` `invite_code` `invited_by_user_id` `joined_at` `last_login_at` |
| 用户-updateOne | `NLAPP/account/UserUpdateOne` | `openid` `status` `unionid` `phone` `nickname` `avatar_object_id` `level_code` `growth_value` `points_balance` `coins_balance` `invite_code` `invited_by_user_id` `joined_at` `last_login_at` |
| 签到-find | `NLAPP/asset/CheckinFind` | `user_id` `checkin_date` `streak` `points` `uniq_key` `checked_at` |
| 签到-findOne | `NLAPP/asset/CheckinFindOne` | `user_id` `checkin_date` `streak` `points` `uniq_key` `checked_at` |
| 签到-insertOne | `NLAPP/asset/CheckinInsertOne` | `user_id` `checkin_date` `streak` `points` `uniq_key` `checked_at` |
| 签到-updateOne | `NLAPP/asset/CheckinUpdateOne` | `user_id` `checkin_date` `streak` `points` `uniq_key` `checked_at` |
| 金币流水-find | `NLAPP/asset/CoinLedgerFind` | `user_id` `delta` `reason` `kind` `ref_id` `balance_after` `occurred_at` `uniq_key` |
| 金币流水-insertOne | `NLAPP/asset/CoinLedgerInsertOne` | `user_id` `delta` `reason` `kind` `ref_id` `balance_after` `occurred_at` `uniq_key` |
| 卡券-find | `NLAPP/asset/CouponFind` | `user_id` `coupon_type` `template_code` `status` `title` `amount` `min_spend` `scope` `valid_from` `valid_to` `used_order_id` |
| 卡券-findById | `NLAPP/asset/CouponFindById` | `user_id` `coupon_type` `template_code` `status` `title` `amount` `min_spend` `scope` `valid_from` `valid_to` `used_order_id` |
| 卡券-insertOne | `NLAPP/asset/CouponInsertOne` | `user_id` `coupon_type` `template_code` `status` `title` `amount` `min_spend` `scope` `valid_from` `valid_to` `used_order_id` |
| 卡券模板-deleteOne | `NLAPP/asset/CouponTemplateDeleteOne` | `code` `title` `coupon_type` `amount` `min_spend` `scope` `total_stock` `issued_count` `valid_days` `description` `status` |
| 卡券模板-find | `NLAPP/asset/CouponTemplateFind` | `code` `title` `coupon_type` `amount` `min_spend` `scope` `total_stock` `issued_count` `valid_days` `description` `status` |
| 卡券模板-findOne | `NLAPP/asset/CouponTemplateFindOne` | `code` `title` `coupon_type` `amount` `min_spend` `scope` `total_stock` `issued_count` `valid_days` `description` `status` |
| 卡券模板-insertOne | `NLAPP/asset/CouponTemplateInsertOne` | `code` `title` `coupon_type` `amount` `min_spend` `scope` `total_stock` `issued_count` `valid_days` `description` `status` |
| 卡券模板-updateOne | `NLAPP/asset/CouponTemplateUpdateOne` | `code` `title` `coupon_type` `amount` `min_spend` `scope` `total_stock` `issued_count` `valid_days` `description` `status` |
| 卡券-updateOne | `NLAPP/asset/CouponUpdateOne` | `user_id` `coupon_type` `template_code` `status` `title` `amount` `min_spend` `scope` `valid_from` `valid_to` `used_order_id` |
| 积分流水-find | `NLAPP/asset/PointsLedgerFind` | `user_id` `ref_type` `delta` `reason` `ref_id` `balance_after` `occurred_at` `uniq_key` |
| 积分流水-insertOne | `NLAPP/asset/PointsLedgerInsertOne` | `user_id` `ref_type` `delta` `reason` `ref_id` `balance_after` `occurred_at` `uniq_key` |
| 创作者-find | `NLAPP/content/CreatorFind` | `code` `creator_type` `name` `avatar_object_id` `verified` `bio` `level_code` `followers_base` |
| 创作者-findById | `NLAPP/content/CreatorFindById` | `code` `creator_type` `name` `avatar_object_id` `verified` `bio` `level_code` `followers_base` |
| 创作者-insertOne | `NLAPP/content/CreatorInsertOne` | `code` `creator_type` `name` `avatar_object_id` `verified` `bio` `level_code` `followers_base` |
| 创作者-updateOne | `NLAPP/content/CreatorUpdateOne` | `code` `creator_type` `name` `avatar_object_id` `verified` `bio` `level_code` `followers_base` |
| 媒体对象 - 创建 | `NLAPP/content/MediaObjectCreate` | `object_key` `url` `media_type` `mime` `width` `height` `size_bytes` `duration_ms` `checksum` `uploader` `is_public` |
| 媒体对象 - 删除 | `NLAPP/content/MediaObjectDelete` | `object_key` `url` `media_type` `mime` `width` `height` `size_bytes` `duration_ms` `checksum` `uploader` `is_public` |
| 媒体对象 - 列表查询 | `NLAPP/content/MediaObjectFind` | `object_key` `url` `media_type` `mime` `width` `height` `size_bytes` `duration_ms` `checksum` `uploader` `is_public` |
| 媒体对象 - 单条查询 | `NLAPP/content/MediaObjectFindOne` | `object_key` `url` `media_type` `mime` `width` `height` `size_bytes` `duration_ms` `checksum` `uploader` `is_public` |
| 媒体对象 - 更新 | `NLAPP/content/MediaObjectUpdate` | `object_key` `url` `media_type` `mime` `width` `height` `size_bytes` `duration_ms` `checksum` `uploader` `is_public` |
| 款式-find | `NLAPP/content/PatternFind` | `code` `rare_type` `name` `status` `image_object_id` `media_text` `tags_text` `price` `original_price` `unlock_level_code` `palette_text` `effect` `is_product` `product_spec_text` `sort_order` `channels` `desc_text` |
| 款式-findById | `NLAPP/content/PatternFindById` | `code` `rare_type` `name` `status` `image_object_id` `media_text` `tags_text` `price` `original_price` `unlock_level_code` `palette_text` `effect` `is_product` `product_spec_text` `sort_order` `channels` `desc_text` |
| 款式-insertOne | `NLAPP/content/PatternInsertOne` | `code` `rare_type` `name` `status` `image_object_id` `media_text` `tags_text` `price` `original_price` `unlock_level_code` `palette_text` `effect` `is_product` `product_spec_text` `sort_order` `channels` `desc_text` |
| 款式-updateOne | `NLAPP/content/PatternUpdateOne` | `code` `rare_type` `name` `status` `image_object_id` `media_text` `tags_text` `price` `original_price` `unlock_level_code` `palette_text` `effect` `is_product` `product_spec_text` `sort_order` `channels` `desc_text` |
| 内容-deleteOne | `NLAPP/content/PostDeleteOne` | `code` `media_type` `creator_id` `status` `title` `desc_text` `cover_object_id` `media_text` `tags_text` `likes_base` `saves_base` `comments_base` `published_at` `related_pattern_id` `channels` |
| 内容-find | `NLAPP/content/PostFind` | `code` `media_type` `creator_id` `status` `title` `desc_text` `cover_object_id` `media_text` `tags_text` `likes_base` `saves_base` `comments_base` `published_at` `related_pattern_id` `channels` |
| 内容-findById | `NLAPP/content/PostFindById` | `code` `media_type` `creator_id` `status` `title` `desc_text` `cover_object_id` `media_text` `tags_text` `likes_base` `saves_base` `comments_base` `published_at` `related_pattern_id` `channels` |
| 内容-insertOne | `NLAPP/content/PostInsertOne` | `code` `media_type` `creator_id` `status` `title` `desc_text` `cover_object_id` `media_text` `tags_text` `likes_base` `saves_base` `comments_base` `published_at` `related_pattern_id` `channels` |
| 内容-updateOne | `NLAPP/content/PostUpdateOne` | `code` `media_type` `creator_id` `status` `title` `desc_text` `cover_object_id` `media_text` `tags_text` `likes_base` `saves_base` `comments_base` `published_at` `related_pattern_id` `channels` |
| 我的分享-deleteOne | `NLAPP/content/ShareDeleteOne` | `user_id` `pattern_id` `image_object_id` `desc_text` `visibility` `shared_at` |
| 我的分享-find | `NLAPP/content/ShareFind` | `user_id` `pattern_id` `image_object_id` `desc_text` `visibility` `shared_at` |
| 我的分享-insertOne | `NLAPP/content/ShareInsertOne` | `user_id` `pattern_id` `image_object_id` `desc_text` `visibility` `shared_at` |
| 话题标签-deleteOne | `NLAPP/content/TopicDeleteOne` | `code` `name` `description` `cover_object_id` `channel` `sort_order` `status` |
| 话题标签-find | `NLAPP/content/TopicFind` | `code` `name` `description` `cover_object_id` `channel` `sort_order` `status` |
| 话题标签-findOne | `NLAPP/content/TopicFindOne` | `code` `name` `description` `cover_object_id` `channel` `sort_order` `status` |
| 话题标签-insertOne | `NLAPP/content/TopicInsertOne` | `code` `name` `description` `cover_object_id` `channel` `sort_order` `status` |
| 话题标签-updateOne | `NLAPP/content/TopicUpdateOne` | `code` `name` `description` `cover_object_id` `channel` `sort_order` `status` |
| 活动-find | `NLAPP/growth/ActivityFind` | `code` `status` `title` `desc_text` `image_object_id` `tag` `starts_at` `ends_at` `rewards_text` `participants_base` `progress` `sort_order` `channel` |
| 活动-findById | `NLAPP/growth/ActivityFindById` | `code` `status` `title` `desc_text` `image_object_id` `tag` `starts_at` `ends_at` `rewards_text` `participants_base` `progress` `sort_order` `channel` |
| 活动-insertOne | `NLAPP/growth/ActivityInsertOne` | `code` `status` `title` `desc_text` `image_object_id` `tag` `starts_at` `ends_at` `rewards_text` `participants_base` `progress` `sort_order` `channel` |
| 活动参与-find | `NLAPP/growth/ActivityJoinFind` | `activity_id` `status` `user_id` `reward_claimed` `joined_at` `uniq_key` |
| 活动参与-findOne | `NLAPP/growth/ActivityJoinFindOne` | `activity_id` `status` `user_id` `reward_claimed` `joined_at` `uniq_key` |
| 活动参与-insertOne | `NLAPP/growth/ActivityJoinInsertOne` | `activity_id` `status` `user_id` `reward_claimed` `joined_at` `uniq_key` |
| 活动参与-updateOne | `NLAPP/growth/ActivityJoinUpdateOne` | `activity_id` `status` `user_id` `reward_claimed` `joined_at` `uniq_key` |
| 活动物料-deleteOne | `NLAPP/growth/ActivityMaterialDeleteOne` | `activity_id` `material_type` `title` `object_id` `sort_order` `status` |
| 活动物料-find | `NLAPP/growth/ActivityMaterialFind` | `activity_id` `material_type` `title` `object_id` `sort_order` `status` |
| 活动物料-findOne | `NLAPP/growth/ActivityMaterialFindOne` | `activity_id` `material_type` `title` `object_id` `sort_order` `status` |
| 活动物料-insertOne | `NLAPP/growth/ActivityMaterialInsertOne` | `activity_id` `material_type` `title` `object_id` `sort_order` `status` |
| 活动物料-updateOne | `NLAPP/growth/ActivityMaterialUpdateOne` | `activity_id` `material_type` `title` `object_id` `sort_order` `status` |
| 活动奖励-deleteOne | `NLAPP/growth/ActivityRewardDeleteOne` | `activity_id` `reward_type` `name` `points` `coins` `coupon_template_code` `quantity` `stock` `condition_text` `status` `sort_order` |
| 活动奖励-find | `NLAPP/growth/ActivityRewardFind` | `activity_id` `reward_type` `name` `points` `coins` `coupon_template_code` `quantity` `stock` `condition_text` `status` `sort_order` |
| 活动奖励-findOne | `NLAPP/growth/ActivityRewardFindOne` | `activity_id` `reward_type` `name` `points` `coins` `coupon_template_code` `quantity` `stock` `condition_text` `status` `sort_order` |
| 活动奖励-insertOne | `NLAPP/growth/ActivityRewardInsertOne` | `activity_id` `reward_type` `name` `points` `coins` `coupon_template_code` `quantity` `stock` `condition_text` `status` `sort_order` |
| 活动奖励-updateOne | `NLAPP/growth/ActivityRewardUpdateOne` | `activity_id` `reward_type` `name` `points` `coins` `coupon_template_code` `quantity` `stock` `condition_text` `status` `sort_order` |
| 活动-updateOne | `NLAPP/growth/ActivityUpdateOne` | `code` `status` `title` `desc_text` `image_object_id` `tag` `starts_at` `ends_at` `rewards_text` `participants_base` `progress` `sort_order` `channel` |
| 金币任务-deleteOne | `NLAPP/marketing/CoinTaskDeleteOne` | `code` `name` `description` `task_type` `reward_coins` `daily_limit` `status` `sort_order` |
| 金币任务-find | `NLAPP/marketing/CoinTaskFind` | `code` `name` `description` `task_type` `reward_coins` `daily_limit` `status` `sort_order` |
| 金币任务-findOne | `NLAPP/marketing/CoinTaskFindOne` | `code` `name` `description` `task_type` `reward_coins` `daily_limit` `status` `sort_order` |
| 金币任务-insertOne | `NLAPP/marketing/CoinTaskInsertOne` | `code` `name` `description` `task_type` `reward_coins` `daily_limit` `status` `sort_order` |
| 金币任务-updateOne | `NLAPP/marketing/CoinTaskUpdateOne` | `code` `name` `description` `task_type` `reward_coins` `daily_limit` `status` `sort_order` |
| 兑换码-deleteOne | `NLAPP/marketing/RedeemCodeDeleteOne` | `batch_no` `code` `gift_type` `gift_value` `status` `used_by_user_id` `used_at` `valid_to` `note` |
| 兑换码-find | `NLAPP/marketing/RedeemCodeFind` | `batch_no` `code` `gift_type` `gift_value` `status` `used_by_user_id` `used_at` `valid_to` `note` |
| 兑换码-findOne | `NLAPP/marketing/RedeemCodeFindOne` | `batch_no` `code` `gift_type` `gift_value` `status` `used_by_user_id` `used_at` `valid_to` `note` |
| 兑换码-insertOne | `NLAPP/marketing/RedeemCodeInsertOne` | `batch_no` `code` `gift_type` `gift_value` `status` `used_by_user_id` `used_at` `valid_to` `note` |
| 兑换码-updateOne | `NLAPP/marketing/RedeemCodeUpdateOne` | `batch_no` `code` `gift_type` `gift_value` `status` `used_by_user_id` `used_at` `valid_to` `note` |
| 运营配置-find | `NLAPP/ops/ConfigFind` | `config_key` `config_group` `label` `value_text` `updated_by` |
| 运营配置-findOne | `NLAPP/ops/ConfigFindOne` | `config_key` `config_group` `label` `value_text` `updated_by` |
| 运营配置-insertOne | `NLAPP/ops/ConfigInsertOne` | `config_key` `config_group` `label` `value_text` `updated_by` |
| 运营配置-updateOne | `NLAPP/ops/ConfigUpdateOne` | `config_key` `config_group` `label` `value_text` `updated_by` |
| 消息任务-find | `NLAPP/ops/MessageTaskFind` | `title` `template_code` `audience` `audience_value` `content` `status` `scheduled_at` `sent_at` `sent_count` `failed_count` |
| 消息任务-findOne | `NLAPP/ops/MessageTaskFindOne` | `title` `template_code` `audience` `audience_value` `content` `status` `scheduled_at` `sent_at` `sent_count` `failed_count` |
| 消息任务-insertOne | `NLAPP/ops/MessageTaskInsertOne` | `title` `template_code` `audience` `audience_value` `content` `status` `scheduled_at` `sent_at` `sent_count` `failed_count` |
| 消息任务-updateOne | `NLAPP/ops/MessageTaskUpdateOne` | `title` `template_code` `audience` `audience_value` `content` `status` `scheduled_at` `sent_at` `sent_count` `failed_count` |
| 消息模板-deleteOne | `NLAPP/ops/MessageTemplateDeleteOne` | `code` `title` `scene` `content` `status` |
| 消息模板-find | `NLAPP/ops/MessageTemplateFind` | `code` `title` `scene` `content` `status` |
| 消息模板-findOne | `NLAPP/ops/MessageTemplateFindOne` | `code` `title` `scene` `content` `status` |
| 消息模板-insertOne | `NLAPP/ops/MessageTemplateInsertOne` | `code` `title` `scene` `content` `status` |
| 消息模板-updateOne | `NLAPP/ops/MessageTemplateUpdateOne` | `code` `title` `scene` `content` `status` |
| 运营操作日志-find | `NLAPP/ops/OperationLogFind` | `op_type` `operator` `target_type` `target_ref` `summary` `detail_text` |
| 运营操作日志-insertOne | `NLAPP/ops/OperationLogInsertOne` | `op_type` `operator` `target_type` `target_ref` `summary` `detail_text` |
| 用户标签-deleteOne | `NLAPP/ops/UserTagDeleteOne` | `code` `name` `color` `description` `status` `sort_order` |
| 用户标签-find | `NLAPP/ops/UserTagFind` | `code` `name` `color` `description` `status` `sort_order` |
| 用户标签-findOne | `NLAPP/ops/UserTagFindOne` | `code` `name` `color` `description` `status` `sort_order` |
| 用户标签-insertOne | `NLAPP/ops/UserTagInsertOne` | `code` `name` `color` `description` `status` `sort_order` |
| 用户标签关联-deleteOne | `NLAPP/ops/UserTagLinkDeleteOne` | `user_id` `tag_id` `assigned_by` |
| 用户标签关联-find | `NLAPP/ops/UserTagLinkFind` | `user_id` `tag_id` `assigned_by` |
| 用户标签关联-insertOne | `NLAPP/ops/UserTagLinkInsertOne` | `user_id` `tag_id` `assigned_by` |
| 用户标签-updateOne | `NLAPP/ops/UserTagUpdateOne` | `code` `name` `color` `description` `status` `sort_order` |
| 生产工单推送载荷 | `NLAPP/production/WorkOrderPayload` | `code` `message` `items` `total` `page` `pageSize` `totalPages` `hasNext` |
| 评论-find | `NLAPP/social/CommentFind` | `target_type` `target_id` `status` `user_id` `content` `commented_at` |
| 评论-findById | `NLAPP/social/CommentFindById` | `target_type` `target_id` `status` `user_id` `content` `commented_at` |
| 评论-insertOne | `NLAPP/social/CommentInsertOne` | `target_type` `target_id` `status` `user_id` `content` `commented_at` |
| 评论-updateOne | `NLAPP/social/CommentUpdateOne` | `target_type` `target_id` `status` `user_id` `content` `commented_at` |
| 收藏-deleteOne | `NLAPP/social/FavoriteDeleteOne` | `user_id` `target_type` `target_id` `uniq_key` `favorited_at` |
| 收藏-find | `NLAPP/social/FavoriteFind` | `user_id` `target_type` `target_id` `uniq_key` `favorited_at` |
| 收藏-findOne | `NLAPP/social/FavoriteFindOne` | `user_id` `target_type` `target_id` `uniq_key` `favorited_at` |
| 收藏-insertOne | `NLAPP/social/FavoriteInsertOne` | `user_id` `target_type` `target_id` `uniq_key` `favorited_at` |
| 关注-deleteOne | `NLAPP/social/FollowDeleteOne` | `user_id` `creator_id` `uniq_key` `followed_at` |
| 关注-find | `NLAPP/social/FollowFind` | `user_id` `creator_id` `uniq_key` `followed_at` |
| 关注-findOne | `NLAPP/social/FollowFindOne` | `user_id` `creator_id` `uniq_key` `followed_at` |
| 关注-insertOne | `NLAPP/social/FollowInsertOne` | `user_id` `creator_id` `uniq_key` `followed_at` |
| 点赞-deleteOne | `NLAPP/social/LikeDeleteOne` | `user_id` `target_type` `target_id` `uniq_key` `liked_at` |
| 点赞-find | `NLAPP/social/LikeFind` | `user_id` `target_type` `target_id` `uniq_key` `liked_at` |
| 点赞-findOne | `NLAPP/social/LikeFindOne` | `user_id` `target_type` `target_id` `uniq_key` `liked_at` |
| 点赞-insertOne | `NLAPP/social/LikeInsertOne` | `user_id` `target_type` `target_id` `uniq_key` `liked_at` |
| 售后工单-find | `NLAPP/trade/AfterSaleFind` | `ticket_no` `order_id` `order_no` `user_id` `type` `reason` `description` `status` `priority` `handler` `result` `handled_at` |
| 售后工单-findOne | `NLAPP/trade/AfterSaleFindOne` | `ticket_no` `order_id` `order_no` `user_id` `type` `reason` `description` `status` `priority` `handler` `result` `handled_at` |
| 售后工单-insertOne | `NLAPP/trade/AfterSaleInsertOne` | `ticket_no` `order_id` `order_no` `user_id` `type` `reason` `description` `status` `priority` `handler` `result` `handled_at` |
| 售后工单-updateOne | `NLAPP/trade/AfterSaleUpdateOne` | `ticket_no` `order_id` `order_no` `user_id` `type` `reason` `description` `status` `priority` `handler` `result` `handled_at` |
| 设计草稿-findOne | `NLAPP/trade/DraftFindOne` | `user_id` `pattern_id` `shape_code` `source_post_id` `edited_at` |
| 设计草稿-insertOne | `NLAPP/trade/DraftInsertOne` | `user_id` `pattern_id` `shape_code` `source_post_id` `edited_at` |
| 设计草稿-updateOne | `NLAPP/trade/DraftUpdateOne` | `user_id` `pattern_id` `shape_code` `source_post_id` `edited_at` |
| 发票-find | `NLAPP/trade/InvoiceFind` | `status` `invoice_no` `order_id` `order_no` `user_id` `title` `tax_no` `amount` `email` `issued_at` `file_url` |
| 发票-findOne | `NLAPP/trade/InvoiceFindOne` | `status` `invoice_no` `order_id` `order_no` `user_id` `title` `tax_no` `amount` `email` `issued_at` `file_url` |
| 发票-insertOne | `NLAPP/trade/InvoiceInsertOne` | `status` `invoice_no` `order_id` `order_no` `user_id` `title` `tax_no` `amount` `email` `issued_at` `file_url` |
| 发票-updateOne | `NLAPP/trade/InvoiceUpdateOne` | `status` `invoice_no` `order_id` `order_no` `user_id` `title` `tax_no` `amount` `email` `issued_at` `file_url` |
| 订单取消（生产前） | `NLAPP/trade/OrderCancelOne` | `order_no` `status` `request_id` `payment_status` `user_id` `refund_status` `kind` `pattern_id` `pattern_name` `pattern_image_object_id` `shape_code` `spec_text` `original_amount` `coupon_id` `coupon_amount` `points_used` `points_discount` `shipping_fee` `pay_amount` `fulfillment` `address_text` `pickup_code` `note` `placed_at` `paid_at` `payment_id` `expire_at` `promise_ship_at` `receiver_name` `receiver_phone` `receiver_province` `receiver_city` `receiver_district` `receiver_detail` `address_privacy_no` `production_started_at` `quality_checked_at` `shipped_at` `delivered_at` `completed_at` `refund_amount` `refund_no` `cancel_reason` `cancelled_at` `version` |
| 订单-find | `NLAPP/trade/OrderFind` | `order_no` `status` `request_id` `payment_status` `user_id` `refund_status` `kind` `pattern_id` `pattern_name` `pattern_image_object_id` `shape_code` `spec_text` `original_amount` `coupon_id` `coupon_amount` `points_used` `points_discount` `shipping_fee` `pay_amount` `fulfillment` `address_text` `pickup_code` `note` `placed_at` `paid_at` `payment_id` `expire_at` `promise_ship_at` `receiver_name` `receiver_phone` `receiver_province` `receiver_city` `receiver_district` `receiver_detail` `address_privacy_no` `production_started_at` `quality_checked_at` `shipped_at` `delivered_at` `completed_at` `refund_amount` `refund_no` `cancel_reason` `cancelled_at` `version` |
| 订单-findById | `NLAPP/trade/OrderFindById` | `order_no` `status` `request_id` `payment_status` `user_id` `refund_status` `kind` `pattern_id` `pattern_name` `pattern_image_object_id` `shape_code` `spec_text` `original_amount` `coupon_id` `coupon_amount` `points_used` `points_discount` `shipping_fee` `pay_amount` `fulfillment` `address_text` `pickup_code` `note` `placed_at` `paid_at` `payment_id` `expire_at` `promise_ship_at` `receiver_name` `receiver_phone` `receiver_province` `receiver_city` `receiver_district` `receiver_detail` `address_privacy_no` `production_started_at` `quality_checked_at` `shipped_at` `delivered_at` `completed_at` `refund_amount` `refund_no` `cancel_reason` `cancelled_at` `version` |
| 订单-insertOne | `NLAPP/trade/OrderInsertOne` | `order_no` `status` `request_id` `payment_status` `user_id` `refund_status` `kind` `pattern_id` `pattern_name` `pattern_image_object_id` `shape_code` `spec_text` `original_amount` `coupon_id` `coupon_amount` `points_used` `points_discount` `shipping_fee` `pay_amount` `fulfillment` `address_text` `pickup_code` `note` `placed_at` `paid_at` `payment_id` `expire_at` `promise_ship_at` `receiver_name` `receiver_phone` `receiver_province` `receiver_city` `receiver_district` `receiver_detail` `address_privacy_no` `production_started_at` `quality_checked_at` `shipped_at` `delivered_at` `completed_at` `refund_amount` `refund_no` `cancel_reason` `cancelled_at` `version` |
| 订单明细-find | `NLAPP/trade/OrderItemFind` | `item_no` `item_type` `order_id` `ref_id` `name` `sku_code` `quantity` `unit_price` `amount` `spec_text` |
| 订单明细-findById | `NLAPP/trade/OrderItemFindById` | `item_no` `item_type` `order_id` `ref_id` `name` `sku_code` `quantity` `unit_price` `amount` `spec_text` |
| 订单明细-findOne | `NLAPP/trade/OrderItemFindOne` | `item_no` `item_type` `order_id` `ref_id` `name` `sku_code` `quantity` `unit_price` `amount` `spec_text` |
| 订单明细-insertOne | `NLAPP/trade/OrderItemInsertOne` | `item_no` `item_type` `order_id` `ref_id` `name` `sku_code` `quantity` `unit_price` `amount` `spec_text` |
| 订单明细-updateOne | `NLAPP/trade/OrderItemUpdateOne` | `item_no` `item_type` `order_id` `ref_id` `name` `sku_code` `quantity` `unit_price` `amount` `spec_text` |
| 订单状态日志-find | `NLAPP/trade/OrderStatusLogFind` | `log_no` `from_status` `to_status` `order_id` `operator` `reason` `occurred_at` |
| 订单状态日志-insertOne | `NLAPP/trade/OrderStatusLogInsertOne` | `log_no` `from_status` `to_status` `order_id` `operator` `reason` `occurred_at` |
| 订单-updateOne | `NLAPP/trade/OrderUpdateOne` | `order_no` `status` `request_id` `payment_status` `user_id` `refund_status` `kind` `pattern_id` `pattern_name` `pattern_image_object_id` `shape_code` `spec_text` `original_amount` `coupon_id` `coupon_amount` `points_used` `points_discount` `shipping_fee` `pay_amount` `fulfillment` `address_text` `pickup_code` `note` `placed_at` `paid_at` `payment_id` `expire_at` `promise_ship_at` `receiver_name` `receiver_phone` `receiver_province` `receiver_city` `receiver_district` `receiver_detail` `address_privacy_no` `production_started_at` `quality_checked_at` `shipped_at` `delivered_at` `completed_at` `refund_amount` `refund_no` `cancel_reason` `cancelled_at` `version` |
| 支付事件-findOne | `NLAPP/trade/PaymentEventFindOne` | `event_type` `event_key` `status` `out_trade_no` `transaction_id` `payload_text` `error_text` `processed_at` |
| 支付事件-insertOne | `NLAPP/trade/PaymentEventInsertOne` | `event_type` `event_key` `status` `out_trade_no` `transaction_id` `payload_text` `error_text` `processed_at` |
| 支付事件-updateOne | `NLAPP/trade/PaymentEventUpdateOne` | `event_type` `event_key` `status` `out_trade_no` `transaction_id` `payload_text` `error_text` `processed_at` |
| 支付单-find | `NLAPP/trade/PaymentFind` | `status` `payment_no` `order_id` `order_no` `user_id` `openid` `appid` `mchid` `out_trade_no` `prepay_id` `transaction_id` `amount_total` `currency` `expire_at` `paid_at` `closed_at` `raw_text` |
| 支付单-findById | `NLAPP/trade/PaymentFindById` | `status` `payment_no` `order_id` `order_no` `user_id` `openid` `appid` `mchid` `out_trade_no` `prepay_id` `transaction_id` `amount_total` `currency` `expire_at` `paid_at` `closed_at` `raw_text` |
| 支付单-findOne | `NLAPP/trade/PaymentFindOne` | `status` `payment_no` `order_id` `order_no` `user_id` `openid` `appid` `mchid` `out_trade_no` `prepay_id` `transaction_id` `amount_total` `currency` `expire_at` `paid_at` `closed_at` `raw_text` |
| 支付单-insertOne | `NLAPP/trade/PaymentInsertOne` | `status` `payment_no` `order_id` `order_no` `user_id` `openid` `appid` `mchid` `out_trade_no` `prepay_id` `transaction_id` `amount_total` `currency` `expire_at` `paid_at` `closed_at` `raw_text` |
| 支付单-updateOne | `NLAPP/trade/PaymentUpdateOne` | `status` `payment_no` `order_id` `order_no` `user_id` `openid` `appid` `mchid` `out_trade_no` `prepay_id` `transaction_id` `amount_total` `currency` `expire_at` `paid_at` `closed_at` `raw_text` |
| 生产任务-find | `NLAPP/trade/ProductionJobFind` | `status` `job_no` `order_id` `order_no` `user_id` `priority` `due_at` `started_at` `finished_at` `cancelled_at` `cancel_reason` `specs_text` `operator` `note` |
| 生产任务-findById | `NLAPP/trade/ProductionJobFindById` | `status` `job_no` `order_id` `order_no` `user_id` `priority` `due_at` `started_at` `finished_at` `cancelled_at` `cancel_reason` `specs_text` `operator` `note` |
| 生产任务-findOne | `NLAPP/trade/ProductionJobFindOne` | `status` `job_no` `order_id` `order_no` `user_id` `priority` `due_at` `started_at` `finished_at` `cancelled_at` `cancel_reason` `specs_text` `operator` `note` |
| 生产任务-insertOne | `NLAPP/trade/ProductionJobInsertOne` | `status` `job_no` `order_id` `order_no` `user_id` `priority` `due_at` `started_at` `finished_at` `cancelled_at` `cancel_reason` `specs_text` `operator` `note` |
| 生产任务-updateOne | `NLAPP/trade/ProductionJobUpdateOne` | `status` `job_no` `order_id` `order_no` `user_id` `priority` `due_at` `started_at` `finished_at` `cancelled_at` `cancel_reason` `specs_text` `operator` `note` |
| 质检记录-find | `NLAPP/trade/QualityCheckFind` | `check_no` `job_id` `order_id` `result` `photos_text` `note` `checked_by` `checked_at` |
| 质检记录-findOne | `NLAPP/trade/QualityCheckFindOne` | `check_no` `job_id` `order_id` `result` `photos_text` `note` `checked_by` `checked_at` |
| 质检记录-insertOne | `NLAPP/trade/QualityCheckInsertOne` | `check_no` `job_id` `order_id` `result` `photos_text` `note` `checked_by` `checked_at` |
| 退款事件-findOne | `NLAPP/trade/RefundEventFindOne` | `event_type` `event_key` `status` `out_refund_no` `refund_id` `payload_text` `error_text` `processed_at` |
| 退款事件-insertOne | `NLAPP/trade/RefundEventInsertOne` | `event_type` `event_key` `status` `out_refund_no` `refund_id` `payload_text` `error_text` `processed_at` |
| 退款事件-updateOne | `NLAPP/trade/RefundEventUpdateOne` | `event_type` `event_key` `status` `out_refund_no` `refund_id` `payload_text` `error_text` `processed_at` |
| 退款单-find | `NLAPP/trade/RefundFind` | `status` `refund_no` `out_refund_no` `payment_id` `order_id` `order_no` `user_id` `amount` `reason` `description` `source` `refund_id` `reviewer` `review_note` `refunded_at` `notify_text` |
| 退款单-findById | `NLAPP/trade/RefundFindById` | `status` `refund_no` `out_refund_no` `payment_id` `order_id` `order_no` `user_id` `amount` `reason` `description` `source` `refund_id` `reviewer` `review_note` `refunded_at` `notify_text` |
| 退款单-findOne | `NLAPP/trade/RefundFindOne` | `status` `refund_no` `out_refund_no` `payment_id` `order_id` `order_no` `user_id` `amount` `reason` `description` `source` `refund_id` `reviewer` `review_note` `refunded_at` `notify_text` |
| 退款单-insertOne | `NLAPP/trade/RefundInsertOne` | `status` `refund_no` `out_refund_no` `payment_id` `order_id` `order_no` `user_id` `amount` `reason` `description` `source` `refund_id` `reviewer` `review_note` `refunded_at` `notify_text` |
| 退款申请-find | `NLAPP/trade/RefundRequestFind` | `refund_no` `order_id` `order_no` `user_id` `amount` `reason` `description` `status` `reviewer` `review_note` `reviewed_at` `refunded_at` |
| 退款申请-findOne | `NLAPP/trade/RefundRequestFindOne` | `refund_no` `order_id` `order_no` `user_id` `amount` `reason` `description` `status` `reviewer` `review_note` `reviewed_at` `refunded_at` |
| 退款申请-insertOne | `NLAPP/trade/RefundRequestInsertOne` | `refund_no` `order_id` `order_no` `user_id` `amount` `reason` `description` `status` `reviewer` `review_note` `reviewed_at` `refunded_at` |
| 退款申请-updateOne | `NLAPP/trade/RefundRequestUpdateOne` | `refund_no` `order_id` `order_no` `user_id` `amount` `reason` `description` `status` `reviewer` `review_note` `reviewed_at` `refunded_at` |
| 退款单-updateOne | `NLAPP/trade/RefundUpdateOne` | `status` `refund_no` `out_refund_no` `payment_id` `order_id` `order_no` `user_id` `amount` `reason` `description` `source` `refund_id` `reviewer` `review_note` `refunded_at` `notify_text` |
| 扫码记录-find | `NLAPP/trade/ScanLogFind` | `scan_type` `scan_no` `order_id` `waybill_id` `operator` `result` `detail_text` `scanned_at` |
| 扫码记录-insertOne | `NLAPP/trade/ScanLogInsertOne` | `scan_type` `scan_no` `order_id` `waybill_id` `operator` `result` `detail_text` `scanned_at` |
| 发货物流-find | `NLAPP/trade/ShipmentFind` | `shipment_no` `order_id` `order_no` `user_id` `carrier` `tracking_no` `status` `address_text` `note` `shipped_at` `delivered_at` |
| 发货物流-findOne | `NLAPP/trade/ShipmentFindOne` | `shipment_no` `order_id` `order_no` `user_id` `carrier` `tracking_no` `status` `address_text` `note` `shipped_at` `delivered_at` |
| 发货物流-insertOne | `NLAPP/trade/ShipmentInsertOne` | `shipment_no` `order_id` `order_no` `user_id` `carrier` `tracking_no` `status` `address_text` `note` `shipped_at` `delivered_at` |
| 发货物流-updateOne | `NLAPP/trade/ShipmentUpdateOne` | `shipment_no` `order_id` `order_no` `user_id` `carrier` `tracking_no` `status` `address_text` `note` `shipped_at` `delivered_at` |
| 电子面单-find | `NLAPP/trade/WaybillFind` | `waybill_no` `status` `order_id` `order_no` `shipment_no` `carrier_code` `carrier_name` `tracking_no` `template` `label_url` `print_data` `address_text` `printed_at` `printed_by` `print_count` `note` |
| 电子面单-findById | `NLAPP/trade/WaybillFindById` | `waybill_no` `status` `order_id` `order_no` `shipment_no` `carrier_code` `carrier_name` `tracking_no` `template` `label_url` `print_data` `address_text` `printed_at` `printed_by` `print_count` `note` |
| 电子面单-findOne | `NLAPP/trade/WaybillFindOne` | `waybill_no` `status` `order_id` `order_no` `shipment_no` `carrier_code` `carrier_name` `tracking_no` `template` `label_url` `print_data` `address_text` `printed_at` `printed_by` `print_count` `note` |
| 电子面单-insertOne | `NLAPP/trade/WaybillInsertOne` | `waybill_no` `status` `order_id` `order_no` `shipment_no` `carrier_code` `carrier_name` `tracking_no` `template` `label_url` `print_data` `address_text` `printed_at` `printed_by` `print_count` `note` |
| 电子面单-updateOne | `NLAPP/trade/WaybillUpdateOne` | `waybill_no` `status` `order_id` `order_no` `shipment_no` `carrier_code` `carrier_name` `tracking_no` `template` `label_url` `print_data` `address_text` `printed_at` `printed_by` `print_count` `note` |

## 2. 通用调用规则

### 2.1 列表查询 `find`

```http
GET /api/v1/data/{routePath}?limit=20&skip=0&filter={"字段":"值"}
```

- `limit` 1–100（默认 20）；`skip` ≥ 0 为偏移量
- 过滤三种写法等价：`filter={"字段":"值"}`、顶层 `?字段=值`、`?filter[字段]=值`；**只支持等值匹配**，值写 `null` 表示 IS NULL
- **不支持** `>` `<` `LIKE`、排序、分组、聚合：需要统计 / 排序 / Top-N 时，把数据取回（`limit` 最大 100，多页用 `skip`）在回答里算
- `data.pagination.total` 是命中总数；要全量就按 `skip += limit` 继续取，直到取满 `total`

### 2.2 单条

```http
GET /api/v1/data/{routePath}/one?filter={"业务键":"值"}   → data.item（没有则 null）
GET /api/v1/data/{routePath}/{uuid}                       → data.item
```

### 2.3 计数

`GET /api/v1/data/{routePath}?limit=1` 后读 `data.pagination.total`。**不要**调 `/count`：该 operation 当前被 `/{id}` 路由抢先匹配，会返回 uuid 解析错误。

## 3. 各服务细节

### 3.1 收货地址-deleteOne `NLAPP/account/AddressDeleteOne`

实体 `NLAPP:account:Address`。

- 可用操作：`deleteOne`(DELETE /:id)
- 字段：
  - `user_id`（string） — 用户ID
  - `receiver`（string） — 收货人
  - `phone`（string） — 手机号
  - `province`（string） — 省
  - `city`（string） — 市
  - `district`（string） — 区
  - `detail`（string） — 详细地址
  - `is_default`（number） — 默认地址
  - `added_at`（string） — 添加时间

### 3.2 收货地址-find `NLAPP/account/AddressFind`

实体 `NLAPP:account:Address`。

- 可用操作：`find`(GET)
- 字段：
  - `user_id`（string） — 用户ID
  - `receiver`（string） — 收货人
  - `phone`（string） — 手机号
  - `province`（string） — 省
  - `city`（string） — 市
  - `district`（string） — 区
  - `detail`（string） — 详细地址
  - `is_default`（number） — 默认地址
  - `added_at`（string） — 添加时间

### 3.3 收货地址-findById `NLAPP/account/AddressFindById`

实体 `NLAPP:account:Address`。

- 可用操作：`findById`(GET /:id)
- 字段：
  - `user_id`（string） — 用户ID
  - `receiver`（string） — 收货人
  - `phone`（string） — 手机号
  - `province`（string） — 省
  - `city`（string） — 市
  - `district`（string） — 区
  - `detail`（string） — 详细地址
  - `is_default`（number） — 默认地址
  - `added_at`（string） — 添加时间

### 3.4 收货地址-insertOne `NLAPP/account/AddressInsertOne`

实体 `NLAPP:account:Address`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `user_id`（string） — 用户ID
  - `receiver`（string） — 收货人
  - `phone`（string） — 手机号
  - `province`（string） — 省
  - `city`（string） — 市
  - `district`（string） — 区
  - `detail`（string） — 详细地址
  - `is_default`（number） — 默认地址
  - `added_at`（string） — 添加时间

### 3.5 收货地址-updateOne `NLAPP/account/AddressUpdateOne`

实体 `NLAPP:account:Address`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `user_id`（string） — 用户ID
  - `receiver`（string） — 收货人
  - `phone`（string） — 手机号
  - `province`（string） — 省
  - `city`（string） — 市
  - `district`（string） — 区
  - `detail`（string） — 详细地址
  - `is_default`（number） — 默认地址
  - `added_at`（string） — 添加时间

### 3.6 十指档案-find `NLAPP/account/NailProfileFind`

实体 `NLAPP:account:NailProfile`。

- 可用操作：`find`(GET)
- 字段：
  - `user_id`（string） — 用户ID
  - `status?`（string）（可空） — 状态
  - `device_type?`（string）（可空） — 设备类型
  - `synced_at?`（string）（可空） — 同步时间
  - `fingers_text`（string） — 十指摘要 JSON

### 3.7 十指档案-findOne `NLAPP/account/NailProfileFindOne`

实体 `NLAPP:account:NailProfile`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `user_id`（string） — 用户ID
  - `status?`（string）（可空） — 状态
  - `device_type?`（string）（可空） — 设备类型
  - `synced_at?`（string）（可空） — 同步时间
  - `fingers_text`（string） — 十指摘要 JSON

### 3.8 十指档案-insertOne `NLAPP/account/NailProfileInsertOne`

实体 `NLAPP:account:NailProfile`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `user_id`（string） — 用户ID
  - `status?`（string）（可空） — 状态
  - `device_type?`（string）（可空） — 设备类型
  - `synced_at?`（string）（可空） — 同步时间
  - `fingers_text`（string） — 十指摘要 JSON

### 3.9 十指档案-updateOne `NLAPP/account/NailProfileUpdateOne`

实体 `NLAPP:account:NailProfile`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `user_id`（string） — 用户ID
  - `status?`（string）（可空） — 状态
  - `device_type?`（string）（可空） — 设备类型
  - `synced_at?`（string）（可空） — 同步时间
  - `fingers_text`（string） — 十指摘要 JSON

### 3.10 用户-find `NLAPP/account/UserFind`

实体 `NLAPP:account:User`。

- 可用操作：`find`(GET)
- 字段：
  - `openid`（string） — openid
  - `status?`（string）（可空） — 状态
  - `unionid?`（string）（可空） — unionid
  - `phone?`（string）（可空） — phone
  - `nickname`（string） — 昵称
  - `avatar_object_id?`（string）（可空） — 头像 objectId
  - `level_code`（string） — 等级 code
  - `growth_value`（number） — 成长值
  - `points_balance`（number） — 积分余额
  - `coins_balance`（number） — 金币余额
  - `invite_code`（string） — 邀请码
  - `invited_by_user_id?`（string）（可空） — 邀请人ID
  - `joined_at`（string） — 加入时间
  - `last_login_at?`（string）（可空） — 最近登录

### 3.11 用户-findById `NLAPP/account/UserFindById`

实体 `NLAPP:account:User`。

- 可用操作：`findById`(GET /:id)
- 字段：
  - `openid`（string） — openid
  - `status?`（string）（可空） — 状态
  - `unionid?`（string）（可空） — unionid
  - `phone?`（string）（可空） — phone
  - `nickname`（string） — 昵称
  - `avatar_object_id?`（string）（可空） — 头像 objectId
  - `level_code`（string） — 等级 code
  - `growth_value`（number） — 成长值
  - `points_balance`（number） — 积分余额
  - `coins_balance`（number） — 金币余额
  - `invite_code`（string） — 邀请码
  - `invited_by_user_id?`（string）（可空） — 邀请人ID
  - `joined_at`（string） — 加入时间
  - `last_login_at?`（string）（可空） — 最近登录

### 3.12 用户-findOne `NLAPP/account/UserFindOne`

实体 `NLAPP:account:User`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `openid`（string） — openid
  - `status?`（string）（可空） — 状态
  - `unionid?`（string）（可空） — unionid
  - `phone?`（string）（可空） — phone
  - `nickname`（string） — 昵称
  - `avatar_object_id?`（string）（可空） — 头像 objectId
  - `level_code`（string） — 等级 code
  - `growth_value`（number） — 成长值
  - `points_balance`（number） — 积分余额
  - `coins_balance`（number） — 金币余额
  - `invite_code`（string） — 邀请码
  - `invited_by_user_id?`（string）（可空） — 邀请人ID
  - `joined_at`（string） — 加入时间
  - `last_login_at?`（string）（可空） — 最近登录

### 3.13 用户-insertOne `NLAPP/account/UserInsertOne`

实体 `NLAPP:account:User`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `openid`（string） — openid
  - `status?`（string）（可空） — 状态
  - `unionid?`（string）（可空） — unionid
  - `phone?`（string）（可空） — phone
  - `nickname`（string） — 昵称
  - `avatar_object_id?`（string）（可空） — 头像 objectId
  - `level_code`（string） — 等级 code
  - `growth_value`（number） — 成长值
  - `points_balance`（number） — 积分余额
  - `coins_balance`（number） — 金币余额
  - `invite_code`（string） — 邀请码
  - `invited_by_user_id?`（string）（可空） — 邀请人ID
  - `joined_at`（string） — 加入时间
  - `last_login_at?`（string）（可空） — 最近登录

### 3.14 用户-updateOne `NLAPP/account/UserUpdateOne`

实体 `NLAPP:account:User`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `openid`（string） — openid
  - `status?`（string）（可空） — 状态
  - `unionid?`（string）（可空） — unionid
  - `phone?`（string）（可空） — phone
  - `nickname`（string） — 昵称
  - `avatar_object_id?`（string）（可空） — 头像 objectId
  - `level_code`（string） — 等级 code
  - `growth_value`（number） — 成长值
  - `points_balance`（number） — 积分余额
  - `coins_balance`（number） — 金币余额
  - `invite_code`（string） — 邀请码
  - `invited_by_user_id?`（string）（可空） — 邀请人ID
  - `joined_at`（string） — 加入时间
  - `last_login_at?`（string）（可空） — 最近登录

### 3.15 签到-find `NLAPP/asset/CheckinFind`

实体 `NLAPP:asset:Checkin`。

- 可用操作：`find`(GET)
- 字段：
  - `user_id`（string） — 用户ID
  - `checkin_date`（string） — 日期
  - `streak`（number） — 连续天数
  - `points`（number） — 获得积分
  - `uniq_key`（string） — 唯一键
  - `checked_at`（string） — 签到时间

### 3.16 签到-findOne `NLAPP/asset/CheckinFindOne`

实体 `NLAPP:asset:Checkin`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `user_id`（string） — 用户ID
  - `checkin_date`（string） — 日期
  - `streak`（number） — 连续天数
  - `points`（number） — 获得积分
  - `uniq_key`（string） — 唯一键
  - `checked_at`（string） — 签到时间

### 3.17 签到-insertOne `NLAPP/asset/CheckinInsertOne`

实体 `NLAPP:asset:Checkin`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `user_id`（string） — 用户ID
  - `checkin_date`（string） — 日期
  - `streak`（number） — 连续天数
  - `points`（number） — 获得积分
  - `uniq_key`（string） — 唯一键
  - `checked_at`（string） — 签到时间

### 3.18 签到-updateOne `NLAPP/asset/CheckinUpdateOne`

实体 `NLAPP:asset:Checkin`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `user_id`（string） — 用户ID
  - `checkin_date`（string） — 日期
  - `streak`（number） — 连续天数
  - `points`（number） — 获得积分
  - `uniq_key`（string） — 唯一键
  - `checked_at`（string） — 签到时间

### 3.19 金币流水-find `NLAPP/asset/CoinLedgerFind`

实体 `NLAPP:asset:CoinLedger`。

- 可用操作：`find`(GET)
- 字段：
  - `user_id`（string） — 用户ID
  - `delta`（number） — 变动
  - `reason`（string） — 原因
  - `kind`（string） — 类型
  - `ref_id`（string） — 引用ID
  - `balance_after`（number） — 变动后余额
  - `occurred_at`（string） — 发生时间
  - `uniq_key`（string） — 唯一键

### 3.20 金币流水-insertOne `NLAPP/asset/CoinLedgerInsertOne`

实体 `NLAPP:asset:CoinLedger`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `user_id`（string） — 用户ID
  - `delta`（number） — 变动
  - `reason`（string） — 原因
  - `kind`（string） — 类型
  - `ref_id`（string） — 引用ID
  - `balance_after`（number） — 变动后余额
  - `occurred_at`（string） — 发生时间
  - `uniq_key`（string） — 唯一键

### 3.21 卡券-find `NLAPP/asset/CouponFind`

实体 `NLAPP:asset:Coupon`。

- 可用操作：`find`(GET)
- 字段：
  - `user_id`（string） — 用户ID
  - `coupon_type?`（string）（可空） — 券类型
  - `template_code`（string） — 模板 code
  - `status?`（string）（可空） — 状态
  - `title`（string） — 名称
  - `amount`（number） — 面额
  - `min_spend`（number） — 门槛
  - `scope`（string） — 适用范围
  - `valid_from`（string） — 生效时间
  - `valid_to`（string） — 失效时间
  - `used_order_id?`（string）（可空） — 使用订单ID

### 3.22 卡券-findById `NLAPP/asset/CouponFindById`

实体 `NLAPP:asset:Coupon`。

- 可用操作：`findById`(GET /:id)
- 字段：
  - `user_id`（string） — 用户ID
  - `coupon_type?`（string）（可空） — 券类型
  - `template_code`（string） — 模板 code
  - `status?`（string）（可空） — 状态
  - `title`（string） — 名称
  - `amount`（number） — 面额
  - `min_spend`（number） — 门槛
  - `scope`（string） — 适用范围
  - `valid_from`（string） — 生效时间
  - `valid_to`（string） — 失效时间
  - `used_order_id?`（string）（可空） — 使用订单ID

### 3.23 卡券-insertOne `NLAPP/asset/CouponInsertOne`

实体 `NLAPP:asset:Coupon`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `user_id`（string） — 用户ID
  - `coupon_type?`（string）（可空） — 券类型
  - `template_code`（string） — 模板 code
  - `status?`（string）（可空） — 状态
  - `title`（string） — 名称
  - `amount`（number） — 面额
  - `min_spend`（number） — 门槛
  - `scope`（string） — 适用范围
  - `valid_from`（string） — 生效时间
  - `valid_to`（string） — 失效时间
  - `used_order_id?`（string）（可空） — 使用订单ID

### 3.24 卡券模板-deleteOne `NLAPP/asset/CouponTemplateDeleteOne`

实体 `NLAPP:asset:CouponTemplate`。

- 可用操作：`deleteOne`(DELETE /:id)
- 字段：
  - `code`（string） — 模板编码
  - `title`（string） — 券名称
  - `coupon_type`（string） — 券类型
  - `amount`（number） — 面额
  - `min_spend`（number） — 使用门槛
  - `scope`（string） — 适用范围
  - `total_stock`（number） — 总库存
  - `issued_count`（number） — 已发放
  - `valid_days`（number） — 有效天数
  - `description?`（string）（可空） — 说明
  - `status`（string） — 状态

### 3.25 卡券模板-find `NLAPP/asset/CouponTemplateFind`

实体 `NLAPP:asset:CouponTemplate`。

- 可用操作：`find`(GET)
- 字段：
  - `code`（string） — 模板编码
  - `title`（string） — 券名称
  - `coupon_type`（string） — 券类型
  - `amount`（number） — 面额
  - `min_spend`（number） — 使用门槛
  - `scope`（string） — 适用范围
  - `total_stock`（number） — 总库存
  - `issued_count`（number） — 已发放
  - `valid_days`（number） — 有效天数
  - `description?`（string）（可空） — 说明
  - `status`（string） — 状态

### 3.26 卡券模板-findOne `NLAPP/asset/CouponTemplateFindOne`

实体 `NLAPP:asset:CouponTemplate`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `code`（string） — 模板编码
  - `title`（string） — 券名称
  - `coupon_type`（string） — 券类型
  - `amount`（number） — 面额
  - `min_spend`（number） — 使用门槛
  - `scope`（string） — 适用范围
  - `total_stock`（number） — 总库存
  - `issued_count`（number） — 已发放
  - `valid_days`（number） — 有效天数
  - `description?`（string）（可空） — 说明
  - `status`（string） — 状态

### 3.27 卡券模板-insertOne `NLAPP/asset/CouponTemplateInsertOne`

实体 `NLAPP:asset:CouponTemplate`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `code`（string） — 模板编码
  - `title`（string） — 券名称
  - `coupon_type`（string） — 券类型
  - `amount`（number） — 面额
  - `min_spend`（number） — 使用门槛
  - `scope`（string） — 适用范围
  - `total_stock`（number） — 总库存
  - `issued_count`（number） — 已发放
  - `valid_days`（number） — 有效天数
  - `description?`（string）（可空） — 说明
  - `status`（string） — 状态

### 3.28 卡券模板-updateOne `NLAPP/asset/CouponTemplateUpdateOne`

实体 `NLAPP:asset:CouponTemplate`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `code`（string） — 模板编码
  - `title`（string） — 券名称
  - `coupon_type`（string） — 券类型
  - `amount`（number） — 面额
  - `min_spend`（number） — 使用门槛
  - `scope`（string） — 适用范围
  - `total_stock`（number） — 总库存
  - `issued_count`（number） — 已发放
  - `valid_days`（number） — 有效天数
  - `description?`（string）（可空） — 说明
  - `status`（string） — 状态

### 3.29 卡券-updateOne `NLAPP/asset/CouponUpdateOne`

实体 `NLAPP:asset:Coupon`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `user_id`（string） — 用户ID
  - `coupon_type?`（string）（可空） — 券类型
  - `template_code`（string） — 模板 code
  - `status?`（string）（可空） — 状态
  - `title`（string） — 名称
  - `amount`（number） — 面额
  - `min_spend`（number） — 门槛
  - `scope`（string） — 适用范围
  - `valid_from`（string） — 生效时间
  - `valid_to`（string） — 失效时间
  - `used_order_id?`（string）（可空） — 使用订单ID

### 3.30 积分流水-find `NLAPP/asset/PointsLedgerFind`

实体 `NLAPP:asset:PointsLedger`。

- 可用操作：`find`(GET)
- 字段：
  - `user_id`（string） — 用户ID
  - `ref_type?`（string）（可空） — 变动来源类型
  - `delta`（number） — 变动
  - `reason`（string） — 原因
  - `ref_id`（string） — 引用ID
  - `balance_after`（number） — 变动后余额
  - `occurred_at`（string） — 发生时间
  - `uniq_key`（string） — 唯一键

### 3.31 积分流水-insertOne `NLAPP/asset/PointsLedgerInsertOne`

实体 `NLAPP:asset:PointsLedger`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `user_id`（string） — 用户ID
  - `ref_type?`（string）（可空） — 变动来源类型
  - `delta`（number） — 变动
  - `reason`（string） — 原因
  - `ref_id`（string） — 引用ID
  - `balance_after`（number） — 变动后余额
  - `occurred_at`（string） — 发生时间
  - `uniq_key`（string） — 唯一键

### 3.32 创作者-find `NLAPP/content/CreatorFind`

实体 `NLAPP:content:Creator`。

- 可用操作：`find`(GET)
- 字段：
  - `code`（string） — 编码
  - `creator_type?`（string）（可空） — 创作者类型
  - `name`（string） — 昵称
  - `avatar_object_id?`（string）（可空） — 头像 objectId
  - `verified`（number） — 认证
  - `bio?`（string）（可空） — 简介
  - `level_code`（string） — 等级 code
  - `followers_base`（number） — 粉丝基数

### 3.33 创作者-findById `NLAPP/content/CreatorFindById`

实体 `NLAPP:content:Creator`。

- 可用操作：`findById`(GET /:id)
- 字段：
  - `code`（string） — 编码
  - `creator_type?`（string）（可空） — 创作者类型
  - `name`（string） — 昵称
  - `avatar_object_id?`（string）（可空） — 头像 objectId
  - `verified`（number） — 认证
  - `bio?`（string）（可空） — 简介
  - `level_code`（string） — 等级 code
  - `followers_base`（number） — 粉丝基数

### 3.34 创作者-insertOne `NLAPP/content/CreatorInsertOne`

实体 `NLAPP:content:Creator`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `code`（string） — 编码
  - `creator_type?`（string）（可空） — 创作者类型
  - `name`（string） — 昵称
  - `avatar_object_id?`（string）（可空） — 头像 objectId
  - `verified`（number） — 认证
  - `bio?`（string）（可空） — 简介
  - `level_code`（string） — 等级 code
  - `followers_base`（number） — 粉丝基数

### 3.35 创作者-updateOne `NLAPP/content/CreatorUpdateOne`

实体 `NLAPP:content:Creator`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `code`（string） — 编码
  - `creator_type?`（string）（可空） — 创作者类型
  - `name`（string） — 昵称
  - `avatar_object_id?`（string）（可空） — 头像 objectId
  - `verified`（number） — 认证
  - `bio?`（string）（可空） — 简介
  - `level_code`（string） — 等级 code
  - `followers_base`（number） — 粉丝基数

### 3.36 媒体对象 - 创建 `NLAPP/content/MediaObjectCreate`

实体 `NLAPP:content:MediaObject`。

- 可用操作：`create`(POST)
- 字段：
  - `object_key`（string） — 对象存储 Key
  - `url?`（string）（可空） — 访问地址
  - `media_type`（string） — 媒体类型
  - `mime?`（string）（可空） — MIME 类型
  - `width?`（number）（可空） — 宽(px)
  - `height?`（number）（可空） — 高(px)
  - `size_bytes?`（number）（可空） — 文件大小(字节)
  - `duration_ms?`（number）（可空） — 时长(毫秒)
  - `checksum?`（string）（可空） — 内容校验和
  - `uploader?`（string）（可空） — 上传人账号
  - `is_public`（boolean） — 是否公开可访问

### 3.37 媒体对象 - 删除 `NLAPP/content/MediaObjectDelete`

实体 `NLAPP:content:MediaObject`。

- 可用操作：`deleteOne`(DELETE /:id)
- 字段：
  - `object_key`（string） — 对象存储 Key
  - `url?`（string）（可空） — 访问地址
  - `media_type`（string） — 媒体类型
  - `mime?`（string）（可空） — MIME 类型
  - `width?`（number）（可空） — 宽(px)
  - `height?`（number）（可空） — 高(px)
  - `size_bytes?`（number）（可空） — 文件大小(字节)
  - `duration_ms?`（number）（可空） — 时长(毫秒)
  - `checksum?`（string）（可空） — 内容校验和
  - `uploader?`（string）（可空） — 上传人账号
  - `is_public`（boolean） — 是否公开可访问

### 3.38 媒体对象 - 列表查询 `NLAPP/content/MediaObjectFind`

实体 `NLAPP:content:MediaObject`。

- 可用操作：`find`(GET)
- 字段：
  - `object_key`（string） — 对象存储 Key
  - `url?`（string）（可空） — 访问地址
  - `media_type`（string） — 媒体类型
  - `mime?`（string）（可空） — MIME 类型
  - `width?`（number）（可空） — 宽(px)
  - `height?`（number）（可空） — 高(px)
  - `size_bytes?`（number）（可空） — 文件大小(字节)
  - `duration_ms?`（number）（可空） — 时长(毫秒)
  - `checksum?`（string）（可空） — 内容校验和
  - `uploader?`（string）（可空） — 上传人账号
  - `is_public`（boolean） — 是否公开可访问

### 3.39 媒体对象 - 单条查询 `NLAPP/content/MediaObjectFindOne`

实体 `NLAPP:content:MediaObject`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `object_key`（string） — 对象存储 Key
  - `url?`（string）（可空） — 访问地址
  - `media_type`（string） — 媒体类型
  - `mime?`（string）（可空） — MIME 类型
  - `width?`（number）（可空） — 宽(px)
  - `height?`（number）（可空） — 高(px)
  - `size_bytes?`（number）（可空） — 文件大小(字节)
  - `duration_ms?`（number）（可空） — 时长(毫秒)
  - `checksum?`（string）（可空） — 内容校验和
  - `uploader?`（string）（可空） — 上传人账号
  - `is_public`（boolean） — 是否公开可访问

### 3.40 媒体对象 - 更新 `NLAPP/content/MediaObjectUpdate`

实体 `NLAPP:content:MediaObject`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `object_key`（string） — 对象存储 Key
  - `url?`（string）（可空） — 访问地址
  - `media_type`（string） — 媒体类型
  - `mime?`（string）（可空） — MIME 类型
  - `width?`（number）（可空） — 宽(px)
  - `height?`（number）（可空） — 高(px)
  - `size_bytes?`（number）（可空） — 文件大小(字节)
  - `duration_ms?`（number）（可空） — 时长(毫秒)
  - `checksum?`（string）（可空） — 内容校验和
  - `uploader?`（string）（可空） — 上传人账号
  - `is_public`（boolean） — 是否公开可访问

### 3.41 款式-find `NLAPP/content/PatternFind`

实体 `NLAPP:content:Pattern`。

- 可用操作：`find`(GET)
- 字段：
  - `code`（string） — 编码
  - `rare_type?`（string）（可空） — 稀有度
  - `name`（string） — 名称
  - `status?`（string）（可空） — 状态
  - `image_object_id`（string） — 图片 objectId
  - `media_text?`（string）（可空） — 媒体 JSON（图片/视频混合，首项为封面）
  - `tags_text`（string） — 标签 JSON
  - `price`（number） — 现价
  - `original_price`（number） — 原价
  - `unlock_level_code?`（string）（可空） — 解锁等级
  - `palette_text`（string） — 色板 JSON
  - `effect`（string） — 效果
  - `is_product`（number） — 可直购
  - `product_spec_text`（string） — 商品规格 JSON
  - `sort_order`（number） — 排序
  - `channels`（string） — 频道 JSON
  - `desc_text`（string） — 描述

### 3.42 款式-findById `NLAPP/content/PatternFindById`

实体 `NLAPP:content:Pattern`。

- 可用操作：`findById`(GET /:id)
- 字段：
  - `code`（string） — 编码
  - `rare_type?`（string）（可空） — 稀有度
  - `name`（string） — 名称
  - `status?`（string）（可空） — 状态
  - `image_object_id`（string） — 图片 objectId
  - `media_text?`（string）（可空） — 媒体 JSON（图片/视频混合，首项为封面）
  - `tags_text`（string） — 标签 JSON
  - `price`（number） — 现价
  - `original_price`（number） — 原价
  - `unlock_level_code?`（string）（可空） — 解锁等级
  - `palette_text`（string） — 色板 JSON
  - `effect`（string） — 效果
  - `is_product`（number） — 可直购
  - `product_spec_text`（string） — 商品规格 JSON
  - `sort_order`（number） — 排序
  - `channels`（string） — 频道 JSON
  - `desc_text`（string） — 描述

### 3.43 款式-insertOne `NLAPP/content/PatternInsertOne`

实体 `NLAPP:content:Pattern`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `code`（string） — 编码
  - `rare_type?`（string）（可空） — 稀有度
  - `name`（string） — 名称
  - `status?`（string）（可空） — 状态
  - `image_object_id`（string） — 图片 objectId
  - `media_text?`（string）（可空） — 媒体 JSON（图片/视频混合，首项为封面）
  - `tags_text`（string） — 标签 JSON
  - `price`（number） — 现价
  - `original_price`（number） — 原价
  - `unlock_level_code?`（string）（可空） — 解锁等级
  - `palette_text`（string） — 色板 JSON
  - `effect`（string） — 效果
  - `is_product`（number） — 可直购
  - `product_spec_text`（string） — 商品规格 JSON
  - `sort_order`（number） — 排序
  - `channels`（string） — 频道 JSON
  - `desc_text`（string） — 描述

### 3.44 款式-updateOne `NLAPP/content/PatternUpdateOne`

实体 `NLAPP:content:Pattern`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `code`（string） — 编码
  - `rare_type?`（string）（可空） — 稀有度
  - `name`（string） — 名称
  - `status?`（string）（可空） — 状态
  - `image_object_id`（string） — 图片 objectId
  - `media_text?`（string）（可空） — 媒体 JSON（图片/视频混合，首项为封面）
  - `tags_text`（string） — 标签 JSON
  - `price`（number） — 现价
  - `original_price`（number） — 原价
  - `unlock_level_code?`（string）（可空） — 解锁等级
  - `palette_text`（string） — 色板 JSON
  - `effect`（string） — 效果
  - `is_product`（number） — 可直购
  - `product_spec_text`（string） — 商品规格 JSON
  - `sort_order`（number） — 排序
  - `channels`（string） — 频道 JSON
  - `desc_text`（string） — 描述

### 3.45 内容-deleteOne `NLAPP/content/PostDeleteOne`

实体 `NLAPP:content:Post`。

- 可用操作：`deleteOne`(DELETE /:id)
- 字段：
  - `code`（string） — 编码
  - `media_type?`（string）（可空） — 媒体类型
  - `creator_id`（string） — 创作者ID
  - `status?`（string）（可空） — 状态
  - `title`（string） — 标题
  - `desc_text`（string） — 正文
  - `cover_object_id`（string） — 封面 objectId
  - `media_text`（string） — 媒体 JSON
  - `tags_text`（string） — 标签 JSON
  - `likes_base`（number） — 点赞基数
  - `saves_base`（number） — 收藏基数
  - `comments_base`（number） — 评论基数
  - `published_at`（string） — 发布时间
  - `related_pattern_id?`（string）（可空） — 关联款式ID
  - `channels`（string） — 频道 JSON

### 3.46 内容-find `NLAPP/content/PostFind`

实体 `NLAPP:content:Post`。

- 可用操作：`find`(GET)
- 字段：
  - `code`（string） — 编码
  - `media_type?`（string）（可空） — 媒体类型
  - `creator_id`（string） — 创作者ID
  - `status?`（string）（可空） — 状态
  - `title`（string） — 标题
  - `desc_text`（string） — 正文
  - `cover_object_id`（string） — 封面 objectId
  - `media_text`（string） — 媒体 JSON
  - `tags_text`（string） — 标签 JSON
  - `likes_base`（number） — 点赞基数
  - `saves_base`（number） — 收藏基数
  - `comments_base`（number） — 评论基数
  - `published_at`（string） — 发布时间
  - `related_pattern_id?`（string）（可空） — 关联款式ID
  - `channels`（string） — 频道 JSON

### 3.47 内容-findById `NLAPP/content/PostFindById`

实体 `NLAPP:content:Post`。

- 可用操作：`findById`(GET /:id)
- 字段：
  - `code`（string） — 编码
  - `media_type?`（string）（可空） — 媒体类型
  - `creator_id`（string） — 创作者ID
  - `status?`（string）（可空） — 状态
  - `title`（string） — 标题
  - `desc_text`（string） — 正文
  - `cover_object_id`（string） — 封面 objectId
  - `media_text`（string） — 媒体 JSON
  - `tags_text`（string） — 标签 JSON
  - `likes_base`（number） — 点赞基数
  - `saves_base`（number） — 收藏基数
  - `comments_base`（number） — 评论基数
  - `published_at`（string） — 发布时间
  - `related_pattern_id?`（string）（可空） — 关联款式ID
  - `channels`（string） — 频道 JSON

### 3.48 内容-insertOne `NLAPP/content/PostInsertOne`

实体 `NLAPP:content:Post`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `code`（string） — 编码
  - `media_type?`（string）（可空） — 媒体类型
  - `creator_id`（string） — 创作者ID
  - `status?`（string）（可空） — 状态
  - `title`（string） — 标题
  - `desc_text`（string） — 正文
  - `cover_object_id`（string） — 封面 objectId
  - `media_text`（string） — 媒体 JSON
  - `tags_text`（string） — 标签 JSON
  - `likes_base`（number） — 点赞基数
  - `saves_base`（number） — 收藏基数
  - `comments_base`（number） — 评论基数
  - `published_at`（string） — 发布时间
  - `related_pattern_id?`（string）（可空） — 关联款式ID
  - `channels`（string） — 频道 JSON

### 3.49 内容-updateOne `NLAPP/content/PostUpdateOne`

实体 `NLAPP:content:Post`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `code`（string） — 编码
  - `media_type?`（string）（可空） — 媒体类型
  - `creator_id`（string） — 创作者ID
  - `status?`（string）（可空） — 状态
  - `title`（string） — 标题
  - `desc_text`（string） — 正文
  - `cover_object_id`（string） — 封面 objectId
  - `media_text`（string） — 媒体 JSON
  - `tags_text`（string） — 标签 JSON
  - `likes_base`（number） — 点赞基数
  - `saves_base`（number） — 收藏基数
  - `comments_base`（number） — 评论基数
  - `published_at`（string） — 发布时间
  - `related_pattern_id?`（string）（可空） — 关联款式ID
  - `channels`（string） — 频道 JSON

### 3.50 我的分享-deleteOne `NLAPP/content/ShareDeleteOne`

实体 `NLAPP:content:Share`。

- 可用操作：`deleteOne`(DELETE /:id)
- 字段：
  - `user_id`（string） — 用户ID
  - `pattern_id?`（string）（可空） — 款式ID
  - `image_object_id`（string） — 图片 objectId
  - `desc_text`（string） — 描述
  - `visibility`（string） — 可见性
  - `shared_at`（string） — 分享时间

### 3.51 我的分享-find `NLAPP/content/ShareFind`

实体 `NLAPP:content:Share`。

- 可用操作：`find`(GET)
- 字段：
  - `user_id`（string） — 用户ID
  - `pattern_id?`（string）（可空） — 款式ID
  - `image_object_id`（string） — 图片 objectId
  - `desc_text`（string） — 描述
  - `visibility`（string） — 可见性
  - `shared_at`（string） — 分享时间

### 3.52 我的分享-insertOne `NLAPP/content/ShareInsertOne`

实体 `NLAPP:content:Share`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `user_id`（string） — 用户ID
  - `pattern_id?`（string）（可空） — 款式ID
  - `image_object_id`（string） — 图片 objectId
  - `desc_text`（string） — 描述
  - `visibility`（string） — 可见性
  - `shared_at`（string） — 分享时间

### 3.53 话题标签-deleteOne `NLAPP/content/TopicDeleteOne`

实体 `NLAPP:content:Topic`。

- 可用操作：`deleteOne`(DELETE /:id)
- 字段：
  - `code`（string） — 编码
  - `name`（string） — 名称
  - `description?`（string）（可空） — 描述
  - `cover_object_id?`（string）（可空） — 封面 objectId
  - `channel`（string） — 频道
  - `sort_order`（number） — 排序
  - `status`（string） — 状态

### 3.54 话题标签-find `NLAPP/content/TopicFind`

话题标签 列表查询（模型升级后重发布，刷新元数据缓存）；实体 `NLAPP:content:Topic`。

- 可用操作：`find`(GET)
- 字段：
  - `code`（string） — 编码
  - `name`（string） — 名称
  - `description?`（string）（可空） — 描述
  - `cover_object_id?`（string）（可空） — 封面 objectId
  - `channel`（string） — 频道
  - `sort_order`（number） — 排序
  - `status`（string） — 状态

### 3.55 话题标签-findOne `NLAPP/content/TopicFindOne`

实体 `NLAPP:content:Topic`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `code`（string） — 编码
  - `name`（string） — 名称
  - `description?`（string）（可空） — 描述
  - `cover_object_id?`（string）（可空） — 封面 objectId
  - `channel`（string） — 频道
  - `sort_order`（number） — 排序
  - `status`（string） — 状态

### 3.56 话题标签-insertOne `NLAPP/content/TopicInsertOne`

实体 `NLAPP:content:Topic`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `code`（string） — 编码
  - `name`（string） — 名称
  - `description?`（string）（可空） — 描述
  - `cover_object_id?`（string）（可空） — 封面 objectId
  - `channel`（string） — 频道
  - `sort_order`（number） — 排序
  - `status`（string） — 状态

### 3.57 话题标签-updateOne `NLAPP/content/TopicUpdateOne`

实体 `NLAPP:content:Topic`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `code`（string） — 编码
  - `name`（string） — 名称
  - `description?`（string）（可空） — 描述
  - `cover_object_id?`（string）（可空） — 封面 objectId
  - `channel`（string） — 频道
  - `sort_order`（number） — 排序
  - `status`（string） — 状态

### 3.58 活动-find `NLAPP/growth/ActivityFind`

实体 `NLAPP:growth:Activity`。

- 可用操作：`find`(GET)
- 字段：
  - `code`（string） — 编码
  - `status?`（string）（可空） — 状态
  - `title`（string） — 标题
  - `desc_text`（string） — 描述
  - `image_object_id`（string） — 主图 objectId
  - `tag`（string） — 标签
  - `starts_at`（string） — 开始时间
  - `ends_at`（string） — 结束时间
  - `rewards_text`（string） — 奖励 JSON
  - `participants_base`（number） — 参与人数基数
  - `progress`（number） — 进度
  - `sort_order`（number） — 排序
  - `channel`（string） — 频道

### 3.59 活动-findById `NLAPP/growth/ActivityFindById`

实体 `NLAPP:growth:Activity`。

- 可用操作：`findById`(GET /:id)
- 字段：
  - `code`（string） — 编码
  - `status?`（string）（可空） — 状态
  - `title`（string） — 标题
  - `desc_text`（string） — 描述
  - `image_object_id`（string） — 主图 objectId
  - `tag`（string） — 标签
  - `starts_at`（string） — 开始时间
  - `ends_at`（string） — 结束时间
  - `rewards_text`（string） — 奖励 JSON
  - `participants_base`（number） — 参与人数基数
  - `progress`（number） — 进度
  - `sort_order`（number） — 排序
  - `channel`（string） — 频道

### 3.60 活动-insertOne `NLAPP/growth/ActivityInsertOne`

实体 `NLAPP:growth:Activity`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `code`（string） — 编码
  - `status?`（string）（可空） — 状态
  - `title`（string） — 标题
  - `desc_text`（string） — 描述
  - `image_object_id`（string） — 主图 objectId
  - `tag`（string） — 标签
  - `starts_at`（string） — 开始时间
  - `ends_at`（string） — 结束时间
  - `rewards_text`（string） — 奖励 JSON
  - `participants_base`（number） — 参与人数基数
  - `progress`（number） — 进度
  - `sort_order`（number） — 排序
  - `channel`（string） — 频道

### 3.61 活动参与-find `NLAPP/growth/ActivityJoinFind`

实体 `NLAPP:growth:ActivityJoin`。

- 可用操作：`find`(GET)
- 字段：
  - `activity_id`（string） — 活动ID
  - `status?`（string）（可空） — 状态
  - `user_id`（string） — 用户ID
  - `reward_claimed`（number） — 已领奖
  - `joined_at`（string） — 参与时间
  - `uniq_key`（string） — 唯一键

### 3.62 活动参与-findOne `NLAPP/growth/ActivityJoinFindOne`

实体 `NLAPP:growth:ActivityJoin`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `activity_id`（string） — 活动ID
  - `status?`（string）（可空） — 状态
  - `user_id`（string） — 用户ID
  - `reward_claimed`（number） — 已领奖
  - `joined_at`（string） — 参与时间
  - `uniq_key`（string） — 唯一键

### 3.63 活动参与-insertOne `NLAPP/growth/ActivityJoinInsertOne`

实体 `NLAPP:growth:ActivityJoin`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `activity_id`（string） — 活动ID
  - `status?`（string）（可空） — 状态
  - `user_id`（string） — 用户ID
  - `reward_claimed`（number） — 已领奖
  - `joined_at`（string） — 参与时间
  - `uniq_key`（string） — 唯一键

### 3.64 活动参与-updateOne `NLAPP/growth/ActivityJoinUpdateOne`

实体 `NLAPP:growth:ActivityJoin`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `activity_id`（string） — 活动ID
  - `status?`（string）（可空） — 状态
  - `user_id`（string） — 用户ID
  - `reward_claimed`（number） — 已领奖
  - `joined_at`（string） — 参与时间
  - `uniq_key`（string） — 唯一键

### 3.65 活动物料-deleteOne `NLAPP/growth/ActivityMaterialDeleteOne`

实体 `NLAPP:growth:ActivityMaterial`。

- 可用操作：`deleteOne`(DELETE /:id)
- 字段：
  - `activity_id`（string） — 活动ID
  - `material_type`（string） — 物料类型
  - `title`（string） — 标题
  - `object_id`（string） — 文件 objectId
  - `sort_order`（number） — 排序
  - `status`（string） — 状态

### 3.66 活动物料-find `NLAPP/growth/ActivityMaterialFind`

实体 `NLAPP:growth:ActivityMaterial`。

- 可用操作：`find`(GET)
- 字段：
  - `activity_id`（string） — 活动ID
  - `material_type`（string） — 物料类型
  - `title`（string） — 标题
  - `object_id`（string） — 文件 objectId
  - `sort_order`（number） — 排序
  - `status`（string） — 状态

### 3.67 活动物料-findOne `NLAPP/growth/ActivityMaterialFindOne`

实体 `NLAPP:growth:ActivityMaterial`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `activity_id`（string） — 活动ID
  - `material_type`（string） — 物料类型
  - `title`（string） — 标题
  - `object_id`（string） — 文件 objectId
  - `sort_order`（number） — 排序
  - `status`（string） — 状态

### 3.68 活动物料-insertOne `NLAPP/growth/ActivityMaterialInsertOne`

实体 `NLAPP:growth:ActivityMaterial`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `activity_id`（string） — 活动ID
  - `material_type`（string） — 物料类型
  - `title`（string） — 标题
  - `object_id`（string） — 文件 objectId
  - `sort_order`（number） — 排序
  - `status`（string） — 状态

### 3.69 活动物料-updateOne `NLAPP/growth/ActivityMaterialUpdateOne`

实体 `NLAPP:growth:ActivityMaterial`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `activity_id`（string） — 活动ID
  - `material_type`（string） — 物料类型
  - `title`（string） — 标题
  - `object_id`（string） — 文件 objectId
  - `sort_order`（number） — 排序
  - `status`（string） — 状态

### 3.70 活动奖励-deleteOne `NLAPP/growth/ActivityRewardDeleteOne`

实体 `NLAPP:growth:ActivityReward`。

- 可用操作：`deleteOne`(DELETE /:id)
- 字段：
  - `activity_id`（string） — 活动ID
  - `reward_type`（string） — 奖励类型
  - `name`（string） — 奖励名称
  - `points?`（number）（可空） — 积分
  - `coins?`（number）（可空） — 金币
  - `coupon_template_code?`（string）（可空） — 卡券模板
  - `quantity`（number） — 发放数量
  - `stock`（number） — 剩余库存
  - `condition_text?`（string）（可空） — 领取条件
  - `status`（string） — 状态
  - `sort_order`（number） — 排序

### 3.71 活动奖励-find `NLAPP/growth/ActivityRewardFind`

实体 `NLAPP:growth:ActivityReward`。

- 可用操作：`find`(GET)
- 字段：
  - `activity_id`（string） — 活动ID
  - `reward_type`（string） — 奖励类型
  - `name`（string） — 奖励名称
  - `points?`（number）（可空） — 积分
  - `coins?`（number）（可空） — 金币
  - `coupon_template_code?`（string）（可空） — 卡券模板
  - `quantity`（number） — 发放数量
  - `stock`（number） — 剩余库存
  - `condition_text?`（string）（可空） — 领取条件
  - `status`（string） — 状态
  - `sort_order`（number） — 排序

### 3.72 活动奖励-findOne `NLAPP/growth/ActivityRewardFindOne`

实体 `NLAPP:growth:ActivityReward`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `activity_id`（string） — 活动ID
  - `reward_type`（string） — 奖励类型
  - `name`（string） — 奖励名称
  - `points?`（number）（可空） — 积分
  - `coins?`（number）（可空） — 金币
  - `coupon_template_code?`（string）（可空） — 卡券模板
  - `quantity`（number） — 发放数量
  - `stock`（number） — 剩余库存
  - `condition_text?`（string）（可空） — 领取条件
  - `status`（string） — 状态
  - `sort_order`（number） — 排序

### 3.73 活动奖励-insertOne `NLAPP/growth/ActivityRewardInsertOne`

实体 `NLAPP:growth:ActivityReward`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `activity_id`（string） — 活动ID
  - `reward_type`（string） — 奖励类型
  - `name`（string） — 奖励名称
  - `points?`（number）（可空） — 积分
  - `coins?`（number）（可空） — 金币
  - `coupon_template_code?`（string）（可空） — 卡券模板
  - `quantity`（number） — 发放数量
  - `stock`（number） — 剩余库存
  - `condition_text?`（string）（可空） — 领取条件
  - `status`（string） — 状态
  - `sort_order`（number） — 排序

### 3.74 活动奖励-updateOne `NLAPP/growth/ActivityRewardUpdateOne`

实体 `NLAPP:growth:ActivityReward`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `activity_id`（string） — 活动ID
  - `reward_type`（string） — 奖励类型
  - `name`（string） — 奖励名称
  - `points?`（number）（可空） — 积分
  - `coins?`（number）（可空） — 金币
  - `coupon_template_code?`（string）（可空） — 卡券模板
  - `quantity`（number） — 发放数量
  - `stock`（number） — 剩余库存
  - `condition_text?`（string）（可空） — 领取条件
  - `status`（string） — 状态
  - `sort_order`（number） — 排序

### 3.75 活动-updateOne `NLAPP/growth/ActivityUpdateOne`

运营管理平台：活动编辑 / 上下线；实体 `NLAPP:growth:Activity`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `code`（string） — 编码
  - `status?`（string）（可空） — 状态
  - `title`（string） — 标题
  - `desc_text`（string） — 描述
  - `image_object_id`（string） — 主图 objectId
  - `tag`（string） — 标签
  - `starts_at`（string） — 开始时间
  - `ends_at`（string） — 结束时间
  - `rewards_text`（string） — 奖励 JSON
  - `participants_base`（number） — 参与人数基数
  - `progress`（number） — 进度
  - `sort_order`（number） — 排序
  - `channel`（string） — 频道

### 3.76 金币任务-deleteOne `NLAPP/marketing/CoinTaskDeleteOne`

实体 `NLAPP:marketing:CoinTask`。

- 可用操作：`deleteOne`(DELETE /:id)
- 字段：
  - `code`（string） — 任务编码
  - `name`（string） — 任务名称
  - `description?`（string）（可空） — 任务说明
  - `task_type`（string） — 任务类型
  - `reward_coins`（number） — 奖励金币
  - `daily_limit`（number） — 每日上限
  - `status`（string） — 状态
  - `sort_order`（number） — 排序

### 3.77 金币任务-find `NLAPP/marketing/CoinTaskFind`

实体 `NLAPP:marketing:CoinTask`。

- 可用操作：`find`(GET)
- 字段：
  - `code`（string） — 任务编码
  - `name`（string） — 任务名称
  - `description?`（string）（可空） — 任务说明
  - `task_type`（string） — 任务类型
  - `reward_coins`（number） — 奖励金币
  - `daily_limit`（number） — 每日上限
  - `status`（string） — 状态
  - `sort_order`（number） — 排序

### 3.78 金币任务-findOne `NLAPP/marketing/CoinTaskFindOne`

实体 `NLAPP:marketing:CoinTask`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `code`（string） — 任务编码
  - `name`（string） — 任务名称
  - `description?`（string）（可空） — 任务说明
  - `task_type`（string） — 任务类型
  - `reward_coins`（number） — 奖励金币
  - `daily_limit`（number） — 每日上限
  - `status`（string） — 状态
  - `sort_order`（number） — 排序

### 3.79 金币任务-insertOne `NLAPP/marketing/CoinTaskInsertOne`

实体 `NLAPP:marketing:CoinTask`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `code`（string） — 任务编码
  - `name`（string） — 任务名称
  - `description?`（string）（可空） — 任务说明
  - `task_type`（string） — 任务类型
  - `reward_coins`（number） — 奖励金币
  - `daily_limit`（number） — 每日上限
  - `status`（string） — 状态
  - `sort_order`（number） — 排序

### 3.80 金币任务-updateOne `NLAPP/marketing/CoinTaskUpdateOne`

实体 `NLAPP:marketing:CoinTask`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `code`（string） — 任务编码
  - `name`（string） — 任务名称
  - `description?`（string）（可空） — 任务说明
  - `task_type`（string） — 任务类型
  - `reward_coins`（number） — 奖励金币
  - `daily_limit`（number） — 每日上限
  - `status`（string） — 状态
  - `sort_order`（number） — 排序

### 3.81 兑换码-deleteOne `NLAPP/marketing/RedeemCodeDeleteOne`

实体 `NLAPP:marketing:RedeemCode`。

- 可用操作：`deleteOne`(DELETE /:id)
- 字段：
  - `batch_no`（string） — 批次号
  - `code`（string） — 兑换码
  - `gift_type`（string） — 礼品类型
  - `gift_value`（string） — 礼品值
  - `status`（string） — 状态
  - `used_by_user_id?`（string）（可空） — 使用人ID
  - `used_at?`（string）（可空） — 使用时间
  - `valid_to?`（string）（可空） — 有效期至
  - `note?`（string）（可空） — 备注

### 3.82 兑换码-find `NLAPP/marketing/RedeemCodeFind`

实体 `NLAPP:marketing:RedeemCode`。

- 可用操作：`find`(GET)
- 字段：
  - `batch_no`（string） — 批次号
  - `code`（string） — 兑换码
  - `gift_type`（string） — 礼品类型
  - `gift_value`（string） — 礼品值
  - `status`（string） — 状态
  - `used_by_user_id?`（string）（可空） — 使用人ID
  - `used_at?`（string）（可空） — 使用时间
  - `valid_to?`（string）（可空） — 有效期至
  - `note?`（string）（可空） — 备注

### 3.83 兑换码-findOne `NLAPP/marketing/RedeemCodeFindOne`

实体 `NLAPP:marketing:RedeemCode`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `batch_no`（string） — 批次号
  - `code`（string） — 兑换码
  - `gift_type`（string） — 礼品类型
  - `gift_value`（string） — 礼品值
  - `status`（string） — 状态
  - `used_by_user_id?`（string）（可空） — 使用人ID
  - `used_at?`（string）（可空） — 使用时间
  - `valid_to?`（string）（可空） — 有效期至
  - `note?`（string）（可空） — 备注

### 3.84 兑换码-insertOne `NLAPP/marketing/RedeemCodeInsertOne`

实体 `NLAPP:marketing:RedeemCode`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `batch_no`（string） — 批次号
  - `code`（string） — 兑换码
  - `gift_type`（string） — 礼品类型
  - `gift_value`（string） — 礼品值
  - `status`（string） — 状态
  - `used_by_user_id?`（string）（可空） — 使用人ID
  - `used_at?`（string）（可空） — 使用时间
  - `valid_to?`（string）（可空） — 有效期至
  - `note?`（string）（可空） — 备注

### 3.85 兑换码-updateOne `NLAPP/marketing/RedeemCodeUpdateOne`

实体 `NLAPP:marketing:RedeemCode`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `batch_no`（string） — 批次号
  - `code`（string） — 兑换码
  - `gift_type`（string） — 礼品类型
  - `gift_value`（string） — 礼品值
  - `status`（string） — 状态
  - `used_by_user_id?`（string）（可空） — 使用人ID
  - `used_at?`（string）（可空） — 使用时间
  - `valid_to?`（string）（可空） — 有效期至
  - `note?`（string）（可空） — 备注

### 3.86 运营配置-find `NLAPP/ops/ConfigFind`

实体 `NLAPP:ops:Config`。

- 可用操作：`find`(GET)
- 字段：
  - `config_key`（string） — 配置键
  - `config_group`（string） — 分组
  - `label`（string） — 名称
  - `value_text`（string） — 配置值 JSON
  - `updated_by?`（string）（可空） — 更新人

### 3.87 运营配置-findOne `NLAPP/ops/ConfigFindOne`

实体 `NLAPP:ops:Config`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `config_key`（string） — 配置键
  - `config_group`（string） — 分组
  - `label`（string） — 名称
  - `value_text`（string） — 配置值 JSON
  - `updated_by?`（string）（可空） — 更新人

### 3.88 运营配置-insertOne `NLAPP/ops/ConfigInsertOne`

实体 `NLAPP:ops:Config`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `config_key`（string） — 配置键
  - `config_group`（string） — 分组
  - `label`（string） — 名称
  - `value_text`（string） — 配置值 JSON
  - `updated_by?`（string）（可空） — 更新人

### 3.89 运营配置-updateOne `NLAPP/ops/ConfigUpdateOne`

实体 `NLAPP:ops:Config`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `config_key`（string） — 配置键
  - `config_group`（string） — 分组
  - `label`（string） — 名称
  - `value_text`（string） — 配置值 JSON
  - `updated_by?`（string）（可空） — 更新人

### 3.90 消息任务-find `NLAPP/ops/MessageTaskFind`

实体 `NLAPP:ops:MessageTask`。

- 可用操作：`find`(GET)
- 字段：
  - `title`（string） — 任务标题
  - `template_code?`（string）（可空） — 模板编码
  - `audience`（string） — 人群类型
  - `audience_value?`（string）（可空） — 人群值
  - `content`（string） — 内容
  - `status`（string） — 状态
  - `scheduled_at?`（string）（可空） — 计划发送时间
  - `sent_at?`（string）（可空） — 发送时间
  - `sent_count`（number） — 成功数
  - `failed_count`（number） — 失败数

### 3.91 消息任务-findOne `NLAPP/ops/MessageTaskFindOne`

实体 `NLAPP:ops:MessageTask`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `title`（string） — 任务标题
  - `template_code?`（string）（可空） — 模板编码
  - `audience`（string） — 人群类型
  - `audience_value?`（string）（可空） — 人群值
  - `content`（string） — 内容
  - `status`（string） — 状态
  - `scheduled_at?`（string）（可空） — 计划发送时间
  - `sent_at?`（string）（可空） — 发送时间
  - `sent_count`（number） — 成功数
  - `failed_count`（number） — 失败数

### 3.92 消息任务-insertOne `NLAPP/ops/MessageTaskInsertOne`

实体 `NLAPP:ops:MessageTask`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `title`（string） — 任务标题
  - `template_code?`（string）（可空） — 模板编码
  - `audience`（string） — 人群类型
  - `audience_value?`（string）（可空） — 人群值
  - `content`（string） — 内容
  - `status`（string） — 状态
  - `scheduled_at?`（string）（可空） — 计划发送时间
  - `sent_at?`（string）（可空） — 发送时间
  - `sent_count`（number） — 成功数
  - `failed_count`（number） — 失败数

### 3.93 消息任务-updateOne `NLAPP/ops/MessageTaskUpdateOne`

实体 `NLAPP:ops:MessageTask`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `title`（string） — 任务标题
  - `template_code?`（string）（可空） — 模板编码
  - `audience`（string） — 人群类型
  - `audience_value?`（string）（可空） — 人群值
  - `content`（string） — 内容
  - `status`（string） — 状态
  - `scheduled_at?`（string）（可空） — 计划发送时间
  - `sent_at?`（string）（可空） — 发送时间
  - `sent_count`（number） — 成功数
  - `failed_count`（number） — 失败数

### 3.94 消息模板-deleteOne `NLAPP/ops/MessageTemplateDeleteOne`

实体 `NLAPP:ops:MessageTemplate`。

- 可用操作：`deleteOne`(DELETE /:id)
- 字段：
  - `code`（string） — 模板编码
  - `title`（string） — 标题
  - `scene`（string） — 场景
  - `content`（string） — 内容
  - `status`（string） — 状态

### 3.95 消息模板-find `NLAPP/ops/MessageTemplateFind`

实体 `NLAPP:ops:MessageTemplate`。

- 可用操作：`find`(GET)
- 字段：
  - `code`（string） — 模板编码
  - `title`（string） — 标题
  - `scene`（string） — 场景
  - `content`（string） — 内容
  - `status`（string） — 状态

### 3.96 消息模板-findOne `NLAPP/ops/MessageTemplateFindOne`

实体 `NLAPP:ops:MessageTemplate`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `code`（string） — 模板编码
  - `title`（string） — 标题
  - `scene`（string） — 场景
  - `content`（string） — 内容
  - `status`（string） — 状态

### 3.97 消息模板-insertOne `NLAPP/ops/MessageTemplateInsertOne`

实体 `NLAPP:ops:MessageTemplate`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `code`（string） — 模板编码
  - `title`（string） — 标题
  - `scene`（string） — 场景
  - `content`（string） — 内容
  - `status`（string） — 状态

### 3.98 消息模板-updateOne `NLAPP/ops/MessageTemplateUpdateOne`

实体 `NLAPP:ops:MessageTemplate`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `code`（string） — 模板编码
  - `title`（string） — 标题
  - `scene`（string） — 场景
  - `content`（string） — 内容
  - `status`（string） — 状态

### 3.99 运营操作日志-find `NLAPP/ops/OperationLogFind`

运营操作日志-find（字段 target_ref 升级后重发布）；实体 `NLAPP:ops:OperationLog`。

- 可用操作：`find`(GET)
- 字段：
  - `op_type`（string） — 操作类型
  - `operator`（string） — 操作人
  - `target_type`（string） — 对象类型
  - `target_ref?`（string）（可空） — 对象ID（多态引用）
  - `summary`（string） — 摘要
  - `detail_text`（string） — 详情 JSON

### 3.100 运营操作日志-insertOne `NLAPP/ops/OperationLogInsertOne`

运营操作日志-insertOne（字段 target_ref 升级后重发布）；实体 `NLAPP:ops:OperationLog`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `op_type`（string） — 操作类型
  - `operator`（string） — 操作人
  - `target_type`（string） — 对象类型
  - `target_ref?`（string）（可空） — 对象ID（多态引用）
  - `summary`（string） — 摘要
  - `detail_text`（string） — 详情 JSON

### 3.101 用户标签-deleteOne `NLAPP/ops/UserTagDeleteOne`

实体 `NLAPP:ops:UserTag`。

- 可用操作：`deleteOne`(DELETE /:id)
- 字段：
  - `code`（string） — 标签编码
  - `name`（string） — 标签名称
  - `color?`（string）（可空） — 标签颜色
  - `description?`（string）（可空） — 说明
  - `status`（string） — 状态
  - `sort_order`（number） — 排序

### 3.102 用户标签-find `NLAPP/ops/UserTagFind`

实体 `NLAPP:ops:UserTag`。

- 可用操作：`find`(GET)
- 字段：
  - `code`（string） — 标签编码
  - `name`（string） — 标签名称
  - `color?`（string）（可空） — 标签颜色
  - `description?`（string）（可空） — 说明
  - `status`（string） — 状态
  - `sort_order`（number） — 排序

### 3.103 用户标签-findOne `NLAPP/ops/UserTagFindOne`

实体 `NLAPP:ops:UserTag`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `code`（string） — 标签编码
  - `name`（string） — 标签名称
  - `color?`（string）（可空） — 标签颜色
  - `description?`（string）（可空） — 说明
  - `status`（string） — 状态
  - `sort_order`（number） — 排序

### 3.104 用户标签-insertOne `NLAPP/ops/UserTagInsertOne`

实体 `NLAPP:ops:UserTag`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `code`（string） — 标签编码
  - `name`（string） — 标签名称
  - `color?`（string）（可空） — 标签颜色
  - `description?`（string）（可空） — 说明
  - `status`（string） — 状态
  - `sort_order`（number） — 排序

### 3.105 用户标签关联-deleteOne `NLAPP/ops/UserTagLinkDeleteOne`

实体 `NLAPP:ops:UserTagLink`。

- 可用操作：`deleteOne`(DELETE /:id)
- 字段：
  - `user_id`（string） — 用户ID
  - `tag_id`（string） — 标签ID
  - `assigned_by?`（string）（可空） — 操作人

### 3.106 用户标签关联-find `NLAPP/ops/UserTagLinkFind`

实体 `NLAPP:ops:UserTagLink`。

- 可用操作：`find`(GET)
- 字段：
  - `user_id`（string） — 用户ID
  - `tag_id`（string） — 标签ID
  - `assigned_by?`（string）（可空） — 操作人

### 3.107 用户标签关联-insertOne `NLAPP/ops/UserTagLinkInsertOne`

实体 `NLAPP:ops:UserTagLink`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `user_id`（string） — 用户ID
  - `tag_id`（string） — 标签ID
  - `assigned_by?`（string）（可空） — 操作人

### 3.108 用户标签-updateOne `NLAPP/ops/UserTagUpdateOne`

实体 `NLAPP:ops:UserTag`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `code`（string） — 标签编码
  - `name`（string） — 标签名称
  - `color?`（string）（可空） — 标签颜色
  - `description?`（string）（可空） — 说明
  - `status`（string） — 状态
  - `sort_order`（number） — 排序

### 3.109 生产工单推送载荷 `NLAPP/production/WorkOrderPayload`

按 order_no 组装生产工单推送报文（含用户十指档案），供出站推送使用。

- 可用操作：`find`(GET)
- 字段：
  - `code`（number）
  - `message`（string）
  - `items`（Record<string, unknown>[]）
  - `total`（number）
  - `page`（number）
  - `pageSize`（number）
  - `totalPages`（number）
  - `hasNext`（boolean）

### 3.110 评论-find `NLAPP/social/CommentFind`

实体 `NLAPP:social:Comment`。

- 可用操作：`find`(GET)
- 字段：
  - `target_type?`（string）（可空） — 对象类型
  - `target_id`（string） — 目标ID
  - `status?`（string）（可空） — 状态
  - `user_id`（string） — 用户ID
  - `content`（string） — 内容
  - `commented_at`（string） — 评论时间

### 3.111 评论-findById `NLAPP/social/CommentFindById`

实体 `NLAPP:social:Comment`。

- 可用操作：`findById`(GET /:id)
- 字段：
  - `target_type?`（string）（可空） — 对象类型
  - `target_id`（string） — 目标ID
  - `status?`（string）（可空） — 状态
  - `user_id`（string） — 用户ID
  - `content`（string） — 内容
  - `commented_at`（string） — 评论时间

### 3.112 评论-insertOne `NLAPP/social/CommentInsertOne`

实体 `NLAPP:social:Comment`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `target_type?`（string）（可空） — 对象类型
  - `target_id`（string） — 目标ID
  - `status?`（string）（可空） — 状态
  - `user_id`（string） — 用户ID
  - `content`（string） — 内容
  - `commented_at`（string） — 评论时间

### 3.113 评论-updateOne `NLAPP/social/CommentUpdateOne`

实体 `NLAPP:social:Comment`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `target_type?`（string）（可空） — 对象类型
  - `target_id`（string） — 目标ID
  - `status?`（string）（可空） — 状态
  - `user_id`（string） — 用户ID
  - `content`（string） — 内容
  - `commented_at`（string） — 评论时间

### 3.114 收藏-deleteOne `NLAPP/social/FavoriteDeleteOne`

实体 `NLAPP:social:Favorite`。

- 可用操作：`deleteOne`(DELETE /:id)
- 字段：
  - `user_id`（string） — 用户ID
  - `target_type?`（string）（可空） — 对象类型
  - `target_id`（string） — 目标ID
  - `uniq_key`（string） — 唯一键
  - `favorited_at`（string） — 收藏时间

### 3.115 收藏-find `NLAPP/social/FavoriteFind`

实体 `NLAPP:social:Favorite`。

- 可用操作：`find`(GET)
- 字段：
  - `user_id`（string） — 用户ID
  - `target_type?`（string）（可空） — 对象类型
  - `target_id`（string） — 目标ID
  - `uniq_key`（string） — 唯一键
  - `favorited_at`（string） — 收藏时间

### 3.116 收藏-findOne `NLAPP/social/FavoriteFindOne`

实体 `NLAPP:social:Favorite`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `user_id`（string） — 用户ID
  - `target_type?`（string）（可空） — 对象类型
  - `target_id`（string） — 目标ID
  - `uniq_key`（string） — 唯一键
  - `favorited_at`（string） — 收藏时间

### 3.117 收藏-insertOne `NLAPP/social/FavoriteInsertOne`

实体 `NLAPP:social:Favorite`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `user_id`（string） — 用户ID
  - `target_type?`（string）（可空） — 对象类型
  - `target_id`（string） — 目标ID
  - `uniq_key`（string） — 唯一键
  - `favorited_at`（string） — 收藏时间

### 3.118 关注-deleteOne `NLAPP/social/FollowDeleteOne`

实体 `NLAPP:social:Follow`。

- 可用操作：`deleteOne`(DELETE /:id)
- 字段：
  - `user_id`（string） — 用户ID
  - `creator_id`（string） — 创作者ID
  - `uniq_key`（string） — 唯一键
  - `followed_at`（string） — 关注时间

### 3.119 关注-find `NLAPP/social/FollowFind`

实体 `NLAPP:social:Follow`。

- 可用操作：`find`(GET)
- 字段：
  - `user_id`（string） — 用户ID
  - `creator_id`（string） — 创作者ID
  - `uniq_key`（string） — 唯一键
  - `followed_at`（string） — 关注时间

### 3.120 关注-findOne `NLAPP/social/FollowFindOne`

实体 `NLAPP:social:Follow`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `user_id`（string） — 用户ID
  - `creator_id`（string） — 创作者ID
  - `uniq_key`（string） — 唯一键
  - `followed_at`（string） — 关注时间

### 3.121 关注-insertOne `NLAPP/social/FollowInsertOne`

实体 `NLAPP:social:Follow`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `user_id`（string） — 用户ID
  - `creator_id`（string） — 创作者ID
  - `uniq_key`（string） — 唯一键
  - `followed_at`（string） — 关注时间

### 3.122 点赞-deleteOne `NLAPP/social/LikeDeleteOne`

实体 `NLAPP:social:Like`。

- 可用操作：`deleteOne`(DELETE /:id)
- 字段：
  - `user_id`（string） — 用户ID
  - `target_type?`（string）（可空） — 对象类型
  - `target_id`（string） — 目标ID
  - `uniq_key`（string） — 唯一键
  - `liked_at`（string） — 点赞时间

### 3.123 点赞-find `NLAPP/social/LikeFind`

实体 `NLAPP:social:Like`。

- 可用操作：`find`(GET)
- 字段：
  - `user_id`（string） — 用户ID
  - `target_type?`（string）（可空） — 对象类型
  - `target_id`（string） — 目标ID
  - `uniq_key`（string） — 唯一键
  - `liked_at`（string） — 点赞时间

### 3.124 点赞-findOne `NLAPP/social/LikeFindOne`

实体 `NLAPP:social:Like`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `user_id`（string） — 用户ID
  - `target_type?`（string）（可空） — 对象类型
  - `target_id`（string） — 目标ID
  - `uniq_key`（string） — 唯一键
  - `liked_at`（string） — 点赞时间

### 3.125 点赞-insertOne `NLAPP/social/LikeInsertOne`

实体 `NLAPP:social:Like`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `user_id`（string） — 用户ID
  - `target_type?`（string）（可空） — 对象类型
  - `target_id`（string） — 目标ID
  - `uniq_key`（string） — 唯一键
  - `liked_at`（string） — 点赞时间

### 3.126 售后工单-find `NLAPP/trade/AfterSaleFind`

实体 `NLAPP:trade:AfterSale`。

- 可用操作：`find`(GET)
- 字段：
  - `ticket_no`（string） — 工单号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `type`（string） — 工单类型
  - `reason`（string） — 问题原因
  - `description?`（string）（可空） — 问题描述
  - `status`（string） — 状态
  - `priority`（string） — 优先级
  - `handler?`（string）（可空） — 处理人
  - `result?`（string）（可空） — 处理结果
  - `handled_at?`（string）（可空） — 处理时间

### 3.127 售后工单-findOne `NLAPP/trade/AfterSaleFindOne`

实体 `NLAPP:trade:AfterSale`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `ticket_no`（string） — 工单号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `type`（string） — 工单类型
  - `reason`（string） — 问题原因
  - `description?`（string）（可空） — 问题描述
  - `status`（string） — 状态
  - `priority`（string） — 优先级
  - `handler?`（string）（可空） — 处理人
  - `result?`（string）（可空） — 处理结果
  - `handled_at?`（string）（可空） — 处理时间

### 3.128 售后工单-insertOne `NLAPP/trade/AfterSaleInsertOne`

实体 `NLAPP:trade:AfterSale`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `ticket_no`（string） — 工单号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `type`（string） — 工单类型
  - `reason`（string） — 问题原因
  - `description?`（string）（可空） — 问题描述
  - `status`（string） — 状态
  - `priority`（string） — 优先级
  - `handler?`（string）（可空） — 处理人
  - `result?`（string）（可空） — 处理结果
  - `handled_at?`（string）（可空） — 处理时间

### 3.129 售后工单-updateOne `NLAPP/trade/AfterSaleUpdateOne`

实体 `NLAPP:trade:AfterSale`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `ticket_no`（string） — 工单号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `type`（string） — 工单类型
  - `reason`（string） — 问题原因
  - `description?`（string）（可空） — 问题描述
  - `status`（string） — 状态
  - `priority`（string） — 优先级
  - `handler?`（string）（可空） — 处理人
  - `result?`（string）（可空） — 处理结果
  - `handled_at?`（string）（可空） — 处理时间

### 3.130 设计草稿-findOne `NLAPP/trade/DraftFindOne`

实体 `NLAPP:trade:Draft`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `user_id`（string） — 用户ID
  - `pattern_id?`（string）（可空） — 款式ID
  - `shape_code?`（string）（可空） — 甲型 code
  - `source_post_id?`（string）（可空） — 来源内容ID
  - `edited_at`（string） — 更新时间

### 3.131 设计草稿-insertOne `NLAPP/trade/DraftInsertOne`

实体 `NLAPP:trade:Draft`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `user_id`（string） — 用户ID
  - `pattern_id?`（string）（可空） — 款式ID
  - `shape_code?`（string）（可空） — 甲型 code
  - `source_post_id?`（string）（可空） — 来源内容ID
  - `edited_at`（string） — 更新时间

### 3.132 设计草稿-updateOne `NLAPP/trade/DraftUpdateOne`

实体 `NLAPP:trade:Draft`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `user_id`（string） — 用户ID
  - `pattern_id?`（string）（可空） — 款式ID
  - `shape_code?`（string）（可空） — 甲型 code
  - `source_post_id?`（string）（可空） — 来源内容ID
  - `edited_at`（string） — 更新时间

### 3.133 发票-find `NLAPP/trade/InvoiceFind`

实体 `NLAPP:trade:Invoice`。

- 可用操作：`find`(GET)
- 字段：
  - `status?`（string）（可空） — 状态
  - `invoice_no`（string） — 发票申请号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `title?`（string）（可空） — 发票抬头
  - `tax_no?`（string）（可空） — 税号
  - `amount?`（number）（可空） — 开票金额
  - `email?`（string）（可空） — 接收邮箱
  - `issued_at?`（string）（可空） — 开票时间
  - `file_url?`（string）（可空） — 发票文件

### 3.134 发票-findOne `NLAPP/trade/InvoiceFindOne`

实体 `NLAPP:trade:Invoice`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `status?`（string）（可空） — 状态
  - `invoice_no`（string） — 发票申请号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `title?`（string）（可空） — 发票抬头
  - `tax_no?`（string）（可空） — 税号
  - `amount?`（number）（可空） — 开票金额
  - `email?`（string）（可空） — 接收邮箱
  - `issued_at?`（string）（可空） — 开票时间
  - `file_url?`（string）（可空） — 发票文件

### 3.135 发票-insertOne `NLAPP/trade/InvoiceInsertOne`

实体 `NLAPP:trade:Invoice`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `status?`（string）（可空） — 状态
  - `invoice_no`（string） — 发票申请号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `title?`（string）（可空） — 发票抬头
  - `tax_no?`（string）（可空） — 税号
  - `amount?`（number）（可空） — 开票金额
  - `email?`（string）（可空） — 接收邮箱
  - `issued_at?`（string）（可空） — 开票时间
  - `file_url?`（string）（可空） — 发票文件

### 3.136 发票-updateOne `NLAPP/trade/InvoiceUpdateOne`

实体 `NLAPP:trade:Invoice`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `status?`（string）（可空） — 状态
  - `invoice_no`（string） — 发票申请号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `title?`（string）（可空） — 发票抬头
  - `tax_no?`（string）（可空） — 税号
  - `amount?`（number）（可空） — 开票金额
  - `email?`（string）（可空） — 接收邮箱
  - `issued_at?`（string）（可空） — 开票时间
  - `file_url?`（string）（可空） — 发票文件

### 3.137 订单取消（生产前） `NLAPP/trade/OrderCancelOne`

实体 `NLAPP:trade:Order`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `order_no`（string） — 订单号
  - `status?`（string）（可空） — 订单状态
  - `request_id`（string） — 幂等请求ID
  - `payment_status?`（string）（可空） — 支付状态
  - `user_id`（string） — 用户ID
  - `refund_status?`（string）（可空） — 退款状态
  - `kind`（string） — 订单类型
  - `pattern_id?`（string）（可空） — 款式ID
  - `pattern_name`（string） — 款式名
  - `pattern_image_object_id`（string） — 款式图 objectId
  - `shape_code`（string） — 甲型 code
  - `spec_text`（string） — 规格 JSON
  - `original_amount`（number） — 原价
  - `coupon_id?`（string）（可空） — 优惠券ID
  - `coupon_amount`（number） — 券抵扣
  - `points_used`（number） — 使用积分
  - `points_discount`（number） — 积分抵扣
  - `shipping_fee`（number） — 运费
  - `pay_amount`（number） — 实付
  - `fulfillment`（string） — 履约方式
  - `address_text`（string） — 地址 JSON
  - `pickup_code?`（string）（可空） — 取片码
  - `note`（string） — 备注
  - `placed_at`（string） — 下单时间
  - `paid_at?`（string）（可空） — 支付时间
  - `payment_id?`（string）（可空） — 当前支付单ID
  - `expire_at?`（string）（可空） — 支付过期时间
  - `promise_ship_at?`（string）（可空） — 承诺发货时间
  - `receiver_name?`（string）（可空） — 收件人
  - `receiver_phone?`（string）（可空） — 收件手机号
  - `receiver_province?`（string）（可空） — 收件省
  - `receiver_city?`（string）（可空） — 收件市
  - `receiver_district?`（string）（可空） — 收件区
  - `receiver_detail?`（string）（可空） — 收件详细地址
  - `address_privacy_no?`（string）（可空） — 隐私号
  - `production_started_at?`（string）（可空） — 开始生产时间
  - `quality_checked_at?`（string）（可空） — 质检时间
  - `shipped_at?`（string）（可空） — 发货时间
  - `delivered_at?`（string）（可空） — 签收时间
  - `completed_at?`（string）（可空） — 完成时间
  - `refund_amount?`（number）（可空） — 累计退款
  - `refund_no?`（string）（可空） — 退款单号
  - `cancel_reason?`（string）（可空） — 取消原因
  - `cancelled_at?`（string）（可空） — 取消时间
  - `version?`（number）（可空） — 版本号

### 3.138 订单-find `NLAPP/trade/OrderFind`

实体 `NLAPP:trade:Order`。

- 可用操作：`find`(GET)
- 字段：
  - `order_no`（string） — 订单号
  - `status?`（string）（可空） — 订单状态
  - `request_id`（string） — 幂等请求ID
  - `payment_status?`（string）（可空） — 支付状态
  - `user_id`（string） — 用户ID
  - `refund_status?`（string）（可空） — 退款状态
  - `kind`（string） — 订单类型
  - `pattern_id?`（string）（可空） — 款式ID
  - `pattern_name`（string） — 款式名
  - `pattern_image_object_id`（string） — 款式图 objectId
  - `shape_code`（string） — 甲型 code
  - `spec_text`（string） — 规格 JSON
  - `original_amount`（number） — 原价
  - `coupon_id?`（string）（可空） — 优惠券ID
  - `coupon_amount`（number） — 券抵扣
  - `points_used`（number） — 使用积分
  - `points_discount`（number） — 积分抵扣
  - `shipping_fee`（number） — 运费
  - `pay_amount`（number） — 实付
  - `fulfillment`（string） — 履约方式
  - `address_text`（string） — 地址 JSON
  - `pickup_code?`（string）（可空） — 取片码
  - `note`（string） — 备注
  - `placed_at`（string） — 下单时间
  - `paid_at?`（string）（可空） — 支付时间
  - `payment_id?`（string）（可空） — 当前支付单ID
  - `expire_at?`（string）（可空） — 支付过期时间
  - `promise_ship_at?`（string）（可空） — 承诺发货时间
  - `receiver_name?`（string）（可空） — 收件人
  - `receiver_phone?`（string）（可空） — 收件手机号
  - `receiver_province?`（string）（可空） — 收件省
  - `receiver_city?`（string）（可空） — 收件市
  - `receiver_district?`（string）（可空） — 收件区
  - `receiver_detail?`（string）（可空） — 收件详细地址
  - `address_privacy_no?`（string）（可空） — 隐私号
  - `production_started_at?`（string）（可空） — 开始生产时间
  - `quality_checked_at?`（string）（可空） — 质检时间
  - `shipped_at?`（string）（可空） — 发货时间
  - `delivered_at?`（string）（可空） — 签收时间
  - `completed_at?`（string）（可空） — 完成时间
  - `refund_amount?`（number）（可空） — 累计退款
  - `refund_no?`（string）（可空） — 退款单号
  - `cancel_reason?`（string）（可空） — 取消原因
  - `cancelled_at?`（string）（可空） — 取消时间
  - `version?`（number）（可空） — 版本号

### 3.139 订单-findById `NLAPP/trade/OrderFindById`

实体 `NLAPP:trade:Order`。

- 可用操作：`findById`(GET /:id)
- 字段：
  - `order_no`（string） — 订单号
  - `status?`（string）（可空） — 订单状态
  - `request_id`（string） — 幂等请求ID
  - `payment_status?`（string）（可空） — 支付状态
  - `user_id`（string） — 用户ID
  - `refund_status?`（string）（可空） — 退款状态
  - `kind`（string） — 订单类型
  - `pattern_id?`（string）（可空） — 款式ID
  - `pattern_name`（string） — 款式名
  - `pattern_image_object_id`（string） — 款式图 objectId
  - `shape_code`（string） — 甲型 code
  - `spec_text`（string） — 规格 JSON
  - `original_amount`（number） — 原价
  - `coupon_id?`（string）（可空） — 优惠券ID
  - `coupon_amount`（number） — 券抵扣
  - `points_used`（number） — 使用积分
  - `points_discount`（number） — 积分抵扣
  - `shipping_fee`（number） — 运费
  - `pay_amount`（number） — 实付
  - `fulfillment`（string） — 履约方式
  - `address_text`（string） — 地址 JSON
  - `pickup_code?`（string）（可空） — 取片码
  - `note`（string） — 备注
  - `placed_at`（string） — 下单时间
  - `paid_at?`（string）（可空） — 支付时间
  - `payment_id?`（string）（可空） — 当前支付单ID
  - `expire_at?`（string）（可空） — 支付过期时间
  - `promise_ship_at?`（string）（可空） — 承诺发货时间
  - `receiver_name?`（string）（可空） — 收件人
  - `receiver_phone?`（string）（可空） — 收件手机号
  - `receiver_province?`（string）（可空） — 收件省
  - `receiver_city?`（string）（可空） — 收件市
  - `receiver_district?`（string）（可空） — 收件区
  - `receiver_detail?`（string）（可空） — 收件详细地址
  - `address_privacy_no?`（string）（可空） — 隐私号
  - `production_started_at?`（string）（可空） — 开始生产时间
  - `quality_checked_at?`（string）（可空） — 质检时间
  - `shipped_at?`（string）（可空） — 发货时间
  - `delivered_at?`（string）（可空） — 签收时间
  - `completed_at?`（string）（可空） — 完成时间
  - `refund_amount?`（number）（可空） — 累计退款
  - `refund_no?`（string）（可空） — 退款单号
  - `cancel_reason?`（string）（可空） — 取消原因
  - `cancelled_at?`（string）（可空） — 取消时间
  - `version?`（number）（可空） — 版本号

### 3.140 订单-insertOne `NLAPP/trade/OrderInsertOne`

实体 `NLAPP:trade:Order`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `order_no`（string） — 订单号
  - `status?`（string）（可空） — 订单状态
  - `request_id`（string） — 幂等请求ID
  - `payment_status?`（string）（可空） — 支付状态
  - `user_id`（string） — 用户ID
  - `refund_status?`（string）（可空） — 退款状态
  - `kind`（string） — 订单类型
  - `pattern_id?`（string）（可空） — 款式ID
  - `pattern_name`（string） — 款式名
  - `pattern_image_object_id`（string） — 款式图 objectId
  - `shape_code`（string） — 甲型 code
  - `spec_text`（string） — 规格 JSON
  - `original_amount`（number） — 原价
  - `coupon_id?`（string）（可空） — 优惠券ID
  - `coupon_amount`（number） — 券抵扣
  - `points_used`（number） — 使用积分
  - `points_discount`（number） — 积分抵扣
  - `shipping_fee`（number） — 运费
  - `pay_amount`（number） — 实付
  - `fulfillment`（string） — 履约方式
  - `address_text`（string） — 地址 JSON
  - `pickup_code?`（string）（可空） — 取片码
  - `note`（string） — 备注
  - `placed_at`（string） — 下单时间
  - `paid_at?`（string）（可空） — 支付时间
  - `payment_id?`（string）（可空） — 当前支付单ID
  - `expire_at?`（string）（可空） — 支付过期时间
  - `promise_ship_at?`（string）（可空） — 承诺发货时间
  - `receiver_name?`（string）（可空） — 收件人
  - `receiver_phone?`（string）（可空） — 收件手机号
  - `receiver_province?`（string）（可空） — 收件省
  - `receiver_city?`（string）（可空） — 收件市
  - `receiver_district?`（string）（可空） — 收件区
  - `receiver_detail?`（string）（可空） — 收件详细地址
  - `address_privacy_no?`（string）（可空） — 隐私号
  - `production_started_at?`（string）（可空） — 开始生产时间
  - `quality_checked_at?`（string）（可空） — 质检时间
  - `shipped_at?`（string）（可空） — 发货时间
  - `delivered_at?`（string）（可空） — 签收时间
  - `completed_at?`（string）（可空） — 完成时间
  - `refund_amount?`（number）（可空） — 累计退款
  - `refund_no?`（string）（可空） — 退款单号
  - `cancel_reason?`（string）（可空） — 取消原因
  - `cancelled_at?`（string）（可空） — 取消时间
  - `version?`（number）（可空） — 版本号

### 3.141 订单明细-find `NLAPP/trade/OrderItemFind`

实体 `NLAPP:trade:OrderItem`。

- 可用操作：`find`(GET)
- 字段：
  - `item_no`（string） — 明细号
  - `item_type?`（string）（可空） — 明细类型
  - `order_id`（string） — 订单ID
  - `ref_id?`（string）（可空） — 业务引用ID
  - `name`（string） — 商品/款式名
  - `sku_code?`（string）（可空） — SKU code
  - `quantity`（number） — 数量
  - `unit_price`（number） — 单价
  - `amount`（number） — 小计
  - `spec_text?`（string）（可空） — 规格 JSON

### 3.142 订单明细-findById `NLAPP/trade/OrderItemFindById`

实体 `NLAPP:trade:OrderItem`。

- 可用操作：`findById`(GET /:id)
- 字段：
  - `item_no`（string） — 明细号
  - `item_type?`（string）（可空） — 明细类型
  - `order_id`（string） — 订单ID
  - `ref_id?`（string）（可空） — 业务引用ID
  - `name`（string） — 商品/款式名
  - `sku_code?`（string）（可空） — SKU code
  - `quantity`（number） — 数量
  - `unit_price`（number） — 单价
  - `amount`（number） — 小计
  - `spec_text?`（string）（可空） — 规格 JSON

### 3.143 订单明细-findOne `NLAPP/trade/OrderItemFindOne`

实体 `NLAPP:trade:OrderItem`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `item_no`（string） — 明细号
  - `item_type?`（string）（可空） — 明细类型
  - `order_id`（string） — 订单ID
  - `ref_id?`（string）（可空） — 业务引用ID
  - `name`（string） — 商品/款式名
  - `sku_code?`（string）（可空） — SKU code
  - `quantity`（number） — 数量
  - `unit_price`（number） — 单价
  - `amount`（number） — 小计
  - `spec_text?`（string）（可空） — 规格 JSON

### 3.144 订单明细-insertOne `NLAPP/trade/OrderItemInsertOne`

实体 `NLAPP:trade:OrderItem`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `item_no`（string） — 明细号
  - `item_type?`（string）（可空） — 明细类型
  - `order_id`（string） — 订单ID
  - `ref_id?`（string）（可空） — 业务引用ID
  - `name`（string） — 商品/款式名
  - `sku_code?`（string）（可空） — SKU code
  - `quantity`（number） — 数量
  - `unit_price`（number） — 单价
  - `amount`（number） — 小计
  - `spec_text?`（string）（可空） — 规格 JSON

### 3.145 订单明细-updateOne `NLAPP/trade/OrderItemUpdateOne`

实体 `NLAPP:trade:OrderItem`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `item_no`（string） — 明细号
  - `item_type?`（string）（可空） — 明细类型
  - `order_id`（string） — 订单ID
  - `ref_id?`（string）（可空） — 业务引用ID
  - `name`（string） — 商品/款式名
  - `sku_code?`（string）（可空） — SKU code
  - `quantity`（number） — 数量
  - `unit_price`（number） — 单价
  - `amount`（number） — 小计
  - `spec_text?`（string）（可空） — 规格 JSON

### 3.146 订单状态日志-find `NLAPP/trade/OrderStatusLogFind`

实体 `NLAPP:trade:OrderStatusLog`。

- 可用操作：`find`(GET)
- 字段：
  - `log_no`（string） — 日志号
  - `from_status?`（string）（可空） — 原状态
  - `to_status?`（string）（可空） — 新状态
  - `order_id`（string） — 订单ID
  - `operator?`（string）（可空） — 操作人
  - `reason?`（string）（可空） — 原因
  - `occurred_at`（string） — 发生时间

### 3.147 订单状态日志-insertOne `NLAPP/trade/OrderStatusLogInsertOne`

实体 `NLAPP:trade:OrderStatusLog`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `log_no`（string） — 日志号
  - `from_status?`（string）（可空） — 原状态
  - `to_status?`（string）（可空） — 新状态
  - `order_id`（string） — 订单ID
  - `operator?`（string）（可空） — 操作人
  - `reason?`（string）（可空） — 原因
  - `occurred_at`（string） — 发生时间

### 3.148 订单-updateOne `NLAPP/trade/OrderUpdateOne`

实体 `NLAPP:trade:Order`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `order_no`（string） — 订单号
  - `status?`（string）（可空） — 订单状态
  - `request_id`（string） — 幂等请求ID
  - `payment_status?`（string）（可空） — 支付状态
  - `user_id`（string） — 用户ID
  - `refund_status?`（string）（可空） — 退款状态
  - `kind`（string） — 订单类型
  - `pattern_id?`（string）（可空） — 款式ID
  - `pattern_name`（string） — 款式名
  - `pattern_image_object_id`（string） — 款式图 objectId
  - `shape_code`（string） — 甲型 code
  - `spec_text`（string） — 规格 JSON
  - `original_amount`（number） — 原价
  - `coupon_id?`（string）（可空） — 优惠券ID
  - `coupon_amount`（number） — 券抵扣
  - `points_used`（number） — 使用积分
  - `points_discount`（number） — 积分抵扣
  - `shipping_fee`（number） — 运费
  - `pay_amount`（number） — 实付
  - `fulfillment`（string） — 履约方式
  - `address_text`（string） — 地址 JSON
  - `pickup_code?`（string）（可空） — 取片码
  - `note`（string） — 备注
  - `placed_at`（string） — 下单时间
  - `paid_at?`（string）（可空） — 支付时间
  - `payment_id?`（string）（可空） — 当前支付单ID
  - `expire_at?`（string）（可空） — 支付过期时间
  - `promise_ship_at?`（string）（可空） — 承诺发货时间
  - `receiver_name?`（string）（可空） — 收件人
  - `receiver_phone?`（string）（可空） — 收件手机号
  - `receiver_province?`（string）（可空） — 收件省
  - `receiver_city?`（string）（可空） — 收件市
  - `receiver_district?`（string）（可空） — 收件区
  - `receiver_detail?`（string）（可空） — 收件详细地址
  - `address_privacy_no?`（string）（可空） — 隐私号
  - `production_started_at?`（string）（可空） — 开始生产时间
  - `quality_checked_at?`（string）（可空） — 质检时间
  - `shipped_at?`（string）（可空） — 发货时间
  - `delivered_at?`（string）（可空） — 签收时间
  - `completed_at?`（string）（可空） — 完成时间
  - `refund_amount?`（number）（可空） — 累计退款
  - `refund_no?`（string）（可空） — 退款单号
  - `cancel_reason?`（string）（可空） — 取消原因
  - `cancelled_at?`（string）（可空） — 取消时间
  - `version?`（number）（可空） — 版本号

### 3.149 支付事件-findOne `NLAPP/trade/PaymentEventFindOne`

实体 `NLAPP:trade:PaymentEvent`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `event_type?`（string）（可空） — 事件类型
  - `event_key`（string） — 事件唯一键
  - `status?`（string）（可空） — 处理状态
  - `out_trade_no?`（string）（可空） — 商户交易号
  - `transaction_id?`（string）（可空） — 微信交易号
  - `payload_text?`（string）（可空） — 原始报文
  - `error_text?`（string）（可空） — 错误信息
  - `processed_at?`（string）（可空） — 处理时间

### 3.150 支付事件-insertOne `NLAPP/trade/PaymentEventInsertOne`

实体 `NLAPP:trade:PaymentEvent`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `event_type?`（string）（可空） — 事件类型
  - `event_key`（string） — 事件唯一键
  - `status?`（string）（可空） — 处理状态
  - `out_trade_no?`（string）（可空） — 商户交易号
  - `transaction_id?`（string）（可空） — 微信交易号
  - `payload_text?`（string）（可空） — 原始报文
  - `error_text?`（string）（可空） — 错误信息
  - `processed_at?`（string）（可空） — 处理时间

### 3.151 支付事件-updateOne `NLAPP/trade/PaymentEventUpdateOne`

实体 `NLAPP:trade:PaymentEvent`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `event_type?`（string）（可空） — 事件类型
  - `event_key`（string） — 事件唯一键
  - `status?`（string）（可空） — 处理状态
  - `out_trade_no?`（string）（可空） — 商户交易号
  - `transaction_id?`（string）（可空） — 微信交易号
  - `payload_text?`（string）（可空） — 原始报文
  - `error_text?`（string）（可空） — 错误信息
  - `processed_at?`（string）（可空） — 处理时间

### 3.152 支付单-find `NLAPP/trade/PaymentFind`

实体 `NLAPP:trade:Payment`。

- 可用操作：`find`(GET)
- 字段：
  - `status?`（string）（可空） — 状态
  - `payment_no`（string） — 支付单号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `openid`（string） — openid
  - `appid?`（string）（可空） — AppID
  - `mchid?`（string）（可空） — 商户号
  - `out_trade_no`（string） — 商户交易号
  - `prepay_id?`（string）（可空） — 预支付ID
  - `transaction_id?`（string）（可空） — 微信交易号
  - `amount_total`（number） — 支付金额(分)
  - `currency?`（string）（可空） — 币种
  - `expire_at?`（string）（可空） — 支付过期时间
  - `paid_at?`（string）（可空） — 支付时间
  - `closed_at?`（string）（可空） — 关闭时间
  - `raw_text?`（string）（可空） — 支付原始信息 JSON

### 3.153 支付单-findById `NLAPP/trade/PaymentFindById`

实体 `NLAPP:trade:Payment`。

- 可用操作：`findById`(GET /:id)
- 字段：
  - `status?`（string）（可空） — 状态
  - `payment_no`（string） — 支付单号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `openid`（string） — openid
  - `appid?`（string）（可空） — AppID
  - `mchid?`（string）（可空） — 商户号
  - `out_trade_no`（string） — 商户交易号
  - `prepay_id?`（string）（可空） — 预支付ID
  - `transaction_id?`（string）（可空） — 微信交易号
  - `amount_total`（number） — 支付金额(分)
  - `currency?`（string）（可空） — 币种
  - `expire_at?`（string）（可空） — 支付过期时间
  - `paid_at?`（string）（可空） — 支付时间
  - `closed_at?`（string）（可空） — 关闭时间
  - `raw_text?`（string）（可空） — 支付原始信息 JSON

### 3.154 支付单-findOne `NLAPP/trade/PaymentFindOne`

实体 `NLAPP:trade:Payment`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `status?`（string）（可空） — 状态
  - `payment_no`（string） — 支付单号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `openid`（string） — openid
  - `appid?`（string）（可空） — AppID
  - `mchid?`（string）（可空） — 商户号
  - `out_trade_no`（string） — 商户交易号
  - `prepay_id?`（string）（可空） — 预支付ID
  - `transaction_id?`（string）（可空） — 微信交易号
  - `amount_total`（number） — 支付金额(分)
  - `currency?`（string）（可空） — 币种
  - `expire_at?`（string）（可空） — 支付过期时间
  - `paid_at?`（string）（可空） — 支付时间
  - `closed_at?`（string）（可空） — 关闭时间
  - `raw_text?`（string）（可空） — 支付原始信息 JSON

### 3.155 支付单-insertOne `NLAPP/trade/PaymentInsertOne`

实体 `NLAPP:trade:Payment`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `status?`（string）（可空） — 状态
  - `payment_no`（string） — 支付单号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `openid`（string） — openid
  - `appid?`（string）（可空） — AppID
  - `mchid?`（string）（可空） — 商户号
  - `out_trade_no`（string） — 商户交易号
  - `prepay_id?`（string）（可空） — 预支付ID
  - `transaction_id?`（string）（可空） — 微信交易号
  - `amount_total`（number） — 支付金额(分)
  - `currency?`（string）（可空） — 币种
  - `expire_at?`（string）（可空） — 支付过期时间
  - `paid_at?`（string）（可空） — 支付时间
  - `closed_at?`（string）（可空） — 关闭时间
  - `raw_text?`（string）（可空） — 支付原始信息 JSON

### 3.156 支付单-updateOne `NLAPP/trade/PaymentUpdateOne`

实体 `NLAPP:trade:Payment`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `status?`（string）（可空） — 状态
  - `payment_no`（string） — 支付单号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `openid`（string） — openid
  - `appid?`（string）（可空） — AppID
  - `mchid?`（string）（可空） — 商户号
  - `out_trade_no`（string） — 商户交易号
  - `prepay_id?`（string）（可空） — 预支付ID
  - `transaction_id?`（string）（可空） — 微信交易号
  - `amount_total`（number） — 支付金额(分)
  - `currency?`（string）（可空） — 币种
  - `expire_at?`（string）（可空） — 支付过期时间
  - `paid_at?`（string）（可空） — 支付时间
  - `closed_at?`（string）（可空） — 关闭时间
  - `raw_text?`（string）（可空） — 支付原始信息 JSON

### 3.157 生产任务-find `NLAPP/trade/ProductionJobFind`

实体 `NLAPP:trade:ProductionJob`。

- 可用操作：`find`(GET)
- 字段：
  - `status?`（string）（可空） — 状态
  - `job_no`（string） — 任务号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id?`（string）（可空） — 用户ID
  - `priority`（number） — 优先级
  - `due_at?`（string）（可空） — 承诺完成时间
  - `started_at?`（string）（可空） — 开始时间
  - `finished_at?`（string）（可空） — 完成时间
  - `cancelled_at?`（string）（可空） — 取消时间
  - `cancel_reason?`（string）（可空） — 取消原因
  - `specs_text?`（string）（可空） — 生产规格 JSON
  - `operator?`（string）（可空） — 生产人
  - `note?`（string）（可空） — 备注

### 3.158 生产任务-findById `NLAPP/trade/ProductionJobFindById`

实体 `NLAPP:trade:ProductionJob`。

- 可用操作：`findById`(GET /:id)
- 字段：
  - `status?`（string）（可空） — 状态
  - `job_no`（string） — 任务号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id?`（string）（可空） — 用户ID
  - `priority`（number） — 优先级
  - `due_at?`（string）（可空） — 承诺完成时间
  - `started_at?`（string）（可空） — 开始时间
  - `finished_at?`（string）（可空） — 完成时间
  - `cancelled_at?`（string）（可空） — 取消时间
  - `cancel_reason?`（string）（可空） — 取消原因
  - `specs_text?`（string）（可空） — 生产规格 JSON
  - `operator?`（string）（可空） — 生产人
  - `note?`（string）（可空） — 备注

### 3.159 生产任务-findOne `NLAPP/trade/ProductionJobFindOne`

实体 `NLAPP:trade:ProductionJob`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `status?`（string）（可空） — 状态
  - `job_no`（string） — 任务号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id?`（string）（可空） — 用户ID
  - `priority`（number） — 优先级
  - `due_at?`（string）（可空） — 承诺完成时间
  - `started_at?`（string）（可空） — 开始时间
  - `finished_at?`（string）（可空） — 完成时间
  - `cancelled_at?`（string）（可空） — 取消时间
  - `cancel_reason?`（string）（可空） — 取消原因
  - `specs_text?`（string）（可空） — 生产规格 JSON
  - `operator?`（string）（可空） — 生产人
  - `note?`（string）（可空） — 备注

### 3.160 生产任务-insertOne `NLAPP/trade/ProductionJobInsertOne`

实体 `NLAPP:trade:ProductionJob`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `status?`（string）（可空） — 状态
  - `job_no`（string） — 任务号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id?`（string）（可空） — 用户ID
  - `priority`（number） — 优先级
  - `due_at?`（string）（可空） — 承诺完成时间
  - `started_at?`（string）（可空） — 开始时间
  - `finished_at?`（string）（可空） — 完成时间
  - `cancelled_at?`（string）（可空） — 取消时间
  - `cancel_reason?`（string）（可空） — 取消原因
  - `specs_text?`（string）（可空） — 生产规格 JSON
  - `operator?`（string）（可空） — 生产人
  - `note?`（string）（可空） — 备注

### 3.161 生产任务-updateOne `NLAPP/trade/ProductionJobUpdateOne`

实体 `NLAPP:trade:ProductionJob`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `status?`（string）（可空） — 状态
  - `job_no`（string） — 任务号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id?`（string）（可空） — 用户ID
  - `priority`（number） — 优先级
  - `due_at?`（string）（可空） — 承诺完成时间
  - `started_at?`（string）（可空） — 开始时间
  - `finished_at?`（string）（可空） — 完成时间
  - `cancelled_at?`（string）（可空） — 取消时间
  - `cancel_reason?`（string）（可空） — 取消原因
  - `specs_text?`（string）（可空） — 生产规格 JSON
  - `operator?`（string）（可空） — 生产人
  - `note?`（string）（可空） — 备注

### 3.162 质检记录-find `NLAPP/trade/QualityCheckFind`

实体 `NLAPP:trade:QualityCheck`。

- 可用操作：`find`(GET)
- 字段：
  - `check_no`（string） — 质检号
  - `job_id`（string） — 生产任务ID
  - `order_id`（string） — 订单ID
  - `result`（string） — 结果
  - `photos_text?`（string）（可空） — 照片 JSON
  - `note?`（string）（可空） — 说明
  - `checked_by?`（string）（可空） — 质检人
  - `checked_at`（string） — 质检时间

### 3.163 质检记录-findOne `NLAPP/trade/QualityCheckFindOne`

实体 `NLAPP:trade:QualityCheck`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `check_no`（string） — 质检号
  - `job_id`（string） — 生产任务ID
  - `order_id`（string） — 订单ID
  - `result`（string） — 结果
  - `photos_text?`（string）（可空） — 照片 JSON
  - `note?`（string）（可空） — 说明
  - `checked_by?`（string）（可空） — 质检人
  - `checked_at`（string） — 质检时间

### 3.164 质检记录-insertOne `NLAPP/trade/QualityCheckInsertOne`

实体 `NLAPP:trade:QualityCheck`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `check_no`（string） — 质检号
  - `job_id`（string） — 生产任务ID
  - `order_id`（string） — 订单ID
  - `result`（string） — 结果
  - `photos_text?`（string）（可空） — 照片 JSON
  - `note?`（string）（可空） — 说明
  - `checked_by?`（string）（可空） — 质检人
  - `checked_at`（string） — 质检时间

### 3.165 退款事件-findOne `NLAPP/trade/RefundEventFindOne`

实体 `NLAPP:trade:RefundEvent`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `event_type?`（string）（可空） — 事件类型
  - `event_key`（string） — 事件唯一键
  - `status?`（string）（可空） — 处理状态
  - `out_refund_no?`（string）（可空） — 商户退款号
  - `refund_id?`（string）（可空） — 微信退款单号
  - `payload_text?`（string）（可空） — 原始报文
  - `error_text?`（string）（可空） — 错误信息
  - `processed_at?`（string）（可空） — 处理时间

### 3.166 退款事件-insertOne `NLAPP/trade/RefundEventInsertOne`

实体 `NLAPP:trade:RefundEvent`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `event_type?`（string）（可空） — 事件类型
  - `event_key`（string） — 事件唯一键
  - `status?`（string）（可空） — 处理状态
  - `out_refund_no?`（string）（可空） — 商户退款号
  - `refund_id?`（string）（可空） — 微信退款单号
  - `payload_text?`（string）（可空） — 原始报文
  - `error_text?`（string）（可空） — 错误信息
  - `processed_at?`（string）（可空） — 处理时间

### 3.167 退款事件-updateOne `NLAPP/trade/RefundEventUpdateOne`

实体 `NLAPP:trade:RefundEvent`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `event_type?`（string）（可空） — 事件类型
  - `event_key`（string） — 事件唯一键
  - `status?`（string）（可空） — 处理状态
  - `out_refund_no?`（string）（可空） — 商户退款号
  - `refund_id?`（string）（可空） — 微信退款单号
  - `payload_text?`（string）（可空） — 原始报文
  - `error_text?`（string）（可空） — 错误信息
  - `processed_at?`（string）（可空） — 处理时间

### 3.168 退款单-find `NLAPP/trade/RefundFind`

实体 `NLAPP:trade:Refund`。

- 可用操作：`find`(GET)
- 字段：
  - `status?`（string）（可空） — 状态
  - `refund_no`（string） — 退款单号
  - `out_refund_no`（string） — 商户退款号
  - `payment_id?`（string）（可空） — 支付单ID
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `amount`（number） — 退款金额
  - `reason?`（string）（可空） — 退款原因
  - `description?`（string）（可空） — 说明
  - `source?`（string）（可空） — 退款来源
  - `refund_id?`（string）（可空） — 微信退款单号
  - `reviewer?`（string）（可空） — 审核人
  - `review_note?`（string）（可空） — 审核意见
  - `refunded_at?`（string）（可空） — 退款时间
  - `notify_text?`（string）（可空） — 退款通知 JSON

### 3.169 退款单-findById `NLAPP/trade/RefundFindById`

实体 `NLAPP:trade:Refund`。

- 可用操作：`findById`(GET /:id)
- 字段：
  - `status?`（string）（可空） — 状态
  - `refund_no`（string） — 退款单号
  - `out_refund_no`（string） — 商户退款号
  - `payment_id?`（string）（可空） — 支付单ID
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `amount`（number） — 退款金额
  - `reason?`（string）（可空） — 退款原因
  - `description?`（string）（可空） — 说明
  - `source?`（string）（可空） — 退款来源
  - `refund_id?`（string）（可空） — 微信退款单号
  - `reviewer?`（string）（可空） — 审核人
  - `review_note?`（string）（可空） — 审核意见
  - `refunded_at?`（string）（可空） — 退款时间
  - `notify_text?`（string）（可空） — 退款通知 JSON

### 3.170 退款单-findOne `NLAPP/trade/RefundFindOne`

实体 `NLAPP:trade:Refund`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `status?`（string）（可空） — 状态
  - `refund_no`（string） — 退款单号
  - `out_refund_no`（string） — 商户退款号
  - `payment_id?`（string）（可空） — 支付单ID
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `amount`（number） — 退款金额
  - `reason?`（string）（可空） — 退款原因
  - `description?`（string）（可空） — 说明
  - `source?`（string）（可空） — 退款来源
  - `refund_id?`（string）（可空） — 微信退款单号
  - `reviewer?`（string）（可空） — 审核人
  - `review_note?`（string）（可空） — 审核意见
  - `refunded_at?`（string）（可空） — 退款时间
  - `notify_text?`（string）（可空） — 退款通知 JSON

### 3.171 退款单-insertOne `NLAPP/trade/RefundInsertOne`

实体 `NLAPP:trade:Refund`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `status?`（string）（可空） — 状态
  - `refund_no`（string） — 退款单号
  - `out_refund_no`（string） — 商户退款号
  - `payment_id?`（string）（可空） — 支付单ID
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `amount`（number） — 退款金额
  - `reason?`（string）（可空） — 退款原因
  - `description?`（string）（可空） — 说明
  - `source?`（string）（可空） — 退款来源
  - `refund_id?`（string）（可空） — 微信退款单号
  - `reviewer?`（string）（可空） — 审核人
  - `review_note?`（string）（可空） — 审核意见
  - `refunded_at?`（string）（可空） — 退款时间
  - `notify_text?`（string）（可空） — 退款通知 JSON

### 3.172 退款申请-find `NLAPP/trade/RefundRequestFind`

实体 `NLAPP:trade:RefundRequest`。

- 可用操作：`find`(GET)
- 字段：
  - `refund_no`（string） — 退款单号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `amount`（number） — 退款金额
  - `reason`（string） — 退款原因
  - `description?`（string）（可空） — 补充说明
  - `status`（string） — 状态
  - `reviewer?`（string）（可空） — 审核人
  - `review_note?`（string）（可空） — 审核意见
  - `reviewed_at?`（string）（可空） — 审核时间
  - `refunded_at?`（string）（可空） — 打款时间

### 3.173 退款申请-findOne `NLAPP/trade/RefundRequestFindOne`

实体 `NLAPP:trade:RefundRequest`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `refund_no`（string） — 退款单号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `amount`（number） — 退款金额
  - `reason`（string） — 退款原因
  - `description?`（string）（可空） — 补充说明
  - `status`（string） — 状态
  - `reviewer?`（string）（可空） — 审核人
  - `review_note?`（string）（可空） — 审核意见
  - `reviewed_at?`（string）（可空） — 审核时间
  - `refunded_at?`（string）（可空） — 打款时间

### 3.174 退款申请-insertOne `NLAPP/trade/RefundRequestInsertOne`

实体 `NLAPP:trade:RefundRequest`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `refund_no`（string） — 退款单号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `amount`（number） — 退款金额
  - `reason`（string） — 退款原因
  - `description?`（string）（可空） — 补充说明
  - `status`（string） — 状态
  - `reviewer?`（string）（可空） — 审核人
  - `review_note?`（string）（可空） — 审核意见
  - `reviewed_at?`（string）（可空） — 审核时间
  - `refunded_at?`（string）（可空） — 打款时间

### 3.175 退款申请-updateOne `NLAPP/trade/RefundRequestUpdateOne`

实体 `NLAPP:trade:RefundRequest`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `refund_no`（string） — 退款单号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `amount`（number） — 退款金额
  - `reason`（string） — 退款原因
  - `description?`（string）（可空） — 补充说明
  - `status`（string） — 状态
  - `reviewer?`（string）（可空） — 审核人
  - `review_note?`（string）（可空） — 审核意见
  - `reviewed_at?`（string）（可空） — 审核时间
  - `refunded_at?`（string）（可空） — 打款时间

### 3.176 退款单-updateOne `NLAPP/trade/RefundUpdateOne`

实体 `NLAPP:trade:Refund`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `status?`（string）（可空） — 状态
  - `refund_no`（string） — 退款单号
  - `out_refund_no`（string） — 商户退款号
  - `payment_id?`（string）（可空） — 支付单ID
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `amount`（number） — 退款金额
  - `reason?`（string）（可空） — 退款原因
  - `description?`（string）（可空） — 说明
  - `source?`（string）（可空） — 退款来源
  - `refund_id?`（string）（可空） — 微信退款单号
  - `reviewer?`（string）（可空） — 审核人
  - `review_note?`（string）（可空） — 审核意见
  - `refunded_at?`（string）（可空） — 退款时间
  - `notify_text?`（string）（可空） — 退款通知 JSON

### 3.177 扫码记录-find `NLAPP/trade/ScanLogFind`

实体 `NLAPP:trade:ScanLog`。

- 可用操作：`find`(GET)
- 字段：
  - `scan_type?`（string）（可空） — 扫码类型
  - `scan_no`（string） — 扫码流水号
  - `order_id?`（string）（可空） — 订单ID
  - `waybill_id?`（string）（可空） — 面单ID
  - `operator?`（string）（可空） — 操作人
  - `result`（string） — 结果
  - `detail_text?`（string）（可空） — 扫码内容
  - `scanned_at`（string） — 扫码时间

### 3.178 扫码记录-insertOne `NLAPP/trade/ScanLogInsertOne`

实体 `NLAPP:trade:ScanLog`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `scan_type?`（string）（可空） — 扫码类型
  - `scan_no`（string） — 扫码流水号
  - `order_id?`（string）（可空） — 订单ID
  - `waybill_id?`（string）（可空） — 面单ID
  - `operator?`（string）（可空） — 操作人
  - `result`（string） — 结果
  - `detail_text?`（string）（可空） — 扫码内容
  - `scanned_at`（string） — 扫码时间

### 3.179 发货物流-find `NLAPP/trade/ShipmentFind`

实体 `NLAPP:trade:Shipment`。

- 可用操作：`find`(GET)
- 字段：
  - `shipment_no`（string） — 发货单号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `carrier`（string） — 物流公司
  - `tracking_no`（string） — 物流单号
  - `status`（string） — 物流状态
  - `address_text?`（string）（可空） — 收货地址
  - `note?`（string）（可空） — 备注
  - `shipped_at?`（string）（可空） — 发货时间
  - `delivered_at?`（string）（可空） — 签收时间

### 3.180 发货物流-findOne `NLAPP/trade/ShipmentFindOne`

实体 `NLAPP:trade:Shipment`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `shipment_no`（string） — 发货单号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `carrier`（string） — 物流公司
  - `tracking_no`（string） — 物流单号
  - `status`（string） — 物流状态
  - `address_text?`（string）（可空） — 收货地址
  - `note?`（string）（可空） — 备注
  - `shipped_at?`（string）（可空） — 发货时间
  - `delivered_at?`（string）（可空） — 签收时间

### 3.181 发货物流-insertOne `NLAPP/trade/ShipmentInsertOne`

实体 `NLAPP:trade:Shipment`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `shipment_no`（string） — 发货单号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `carrier`（string） — 物流公司
  - `tracking_no`（string） — 物流单号
  - `status`（string） — 物流状态
  - `address_text?`（string）（可空） — 收货地址
  - `note?`（string）（可空） — 备注
  - `shipped_at?`（string）（可空） — 发货时间
  - `delivered_at?`（string）（可空） — 签收时间

### 3.182 发货物流-updateOne `NLAPP/trade/ShipmentUpdateOne`

实体 `NLAPP:trade:Shipment`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `shipment_no`（string） — 发货单号
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `user_id`（string） — 用户ID
  - `carrier`（string） — 物流公司
  - `tracking_no`（string） — 物流单号
  - `status`（string） — 物流状态
  - `address_text?`（string）（可空） — 收货地址
  - `note?`（string）（可空） — 备注
  - `shipped_at?`（string）（可空） — 发货时间
  - `delivered_at?`（string）（可空） — 签收时间

### 3.183 电子面单-find `NLAPP/trade/WaybillFind`

实体 `NLAPP:trade:Waybill`。

- 可用操作：`find`(GET)
- 字段：
  - `waybill_no`（string） — 面单号
  - `status?`（string）（可空） — 状态
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `shipment_no?`（string）（可空） — 发货单号
  - `carrier_code?`（string）（可空） — 快递编码
  - `carrier_name?`（string）（可空） — 快递公司
  - `tracking_no?`（string）（可空） — 运单号
  - `template?`（string）（可空） — 面单模板
  - `label_url?`（string）（可空） — 面单文件
  - `print_data?`（string）（可空） — 菜鸟打印数据
  - `address_text?`（string）（可空） — 收件信息
  - `printed_at?`（string）（可空） — 打印时间
  - `printed_by?`（string）（可空） — 打印人
  - `print_count?`（number）（可空） — 打印次数
  - `note?`（string）（可空） — 备注

### 3.184 电子面单-findById `NLAPP/trade/WaybillFindById`

实体 `NLAPP:trade:Waybill`。

- 可用操作：`findById`(GET /:id)
- 字段：
  - `waybill_no`（string） — 面单号
  - `status?`（string）（可空） — 状态
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `shipment_no?`（string）（可空） — 发货单号
  - `carrier_code?`（string）（可空） — 快递编码
  - `carrier_name?`（string）（可空） — 快递公司
  - `tracking_no?`（string）（可空） — 运单号
  - `template?`（string）（可空） — 面单模板
  - `label_url?`（string）（可空） — 面单文件
  - `print_data?`（string）（可空） — 菜鸟打印数据
  - `address_text?`（string）（可空） — 收件信息
  - `printed_at?`（string）（可空） — 打印时间
  - `printed_by?`（string）（可空） — 打印人
  - `print_count?`（number）（可空） — 打印次数
  - `note?`（string）（可空） — 备注

### 3.185 电子面单-findOne `NLAPP/trade/WaybillFindOne`

实体 `NLAPP:trade:Waybill`。

- 可用操作：`findOne`(GET /one)
- 字段：
  - `waybill_no`（string） — 面单号
  - `status?`（string）（可空） — 状态
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `shipment_no?`（string）（可空） — 发货单号
  - `carrier_code?`（string）（可空） — 快递编码
  - `carrier_name?`（string）（可空） — 快递公司
  - `tracking_no?`（string）（可空） — 运单号
  - `template?`（string）（可空） — 面单模板
  - `label_url?`（string）（可空） — 面单文件
  - `print_data?`（string）（可空） — 菜鸟打印数据
  - `address_text?`（string）（可空） — 收件信息
  - `printed_at?`（string）（可空） — 打印时间
  - `printed_by?`（string）（可空） — 打印人
  - `print_count?`（number）（可空） — 打印次数
  - `note?`（string）（可空） — 备注

### 3.186 电子面单-insertOne `NLAPP/trade/WaybillInsertOne`

实体 `NLAPP:trade:Waybill`。

- 可用操作：`insertOne`(POST)
- 字段：
  - `waybill_no`（string） — 面单号
  - `status?`（string）（可空） — 状态
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `shipment_no?`（string）（可空） — 发货单号
  - `carrier_code?`（string）（可空） — 快递编码
  - `carrier_name?`（string）（可空） — 快递公司
  - `tracking_no?`（string）（可空） — 运单号
  - `template?`（string）（可空） — 面单模板
  - `label_url?`（string）（可空） — 面单文件
  - `print_data?`（string）（可空） — 菜鸟打印数据
  - `address_text?`（string）（可空） — 收件信息
  - `printed_at?`（string）（可空） — 打印时间
  - `printed_by?`（string）（可空） — 打印人
  - `print_count?`（number）（可空） — 打印次数
  - `note?`（string）（可空） — 备注

### 3.187 电子面单-updateOne `NLAPP/trade/WaybillUpdateOne`

实体 `NLAPP:trade:Waybill`。

- 可用操作：`updateOne`(PATCH /:id)
- 字段：
  - `waybill_no`（string） — 面单号
  - `status?`（string）（可空） — 状态
  - `order_id`（string） — 订单ID
  - `order_no`（string） — 订单号
  - `shipment_no?`（string）（可空） — 发货单号
  - `carrier_code?`（string）（可空） — 快递编码
  - `carrier_name?`（string）（可空） — 快递公司
  - `tracking_no?`（string）（可空） — 运单号
  - `template?`（string）（可空） — 面单模板
  - `label_url?`（string）（可空） — 面单文件
  - `print_data?`（string）（可空） — 菜鸟打印数据
  - `address_text?`（string）（可空） — 收件信息
  - `printed_at?`（string）（可空） — 打印时间
  - `printed_by?`（string）（可空） — 打印人
  - `print_count?`（number）（可空） — 打印次数
  - `note?`（string）（可空） — 备注

## 4. 常见坑（已在本实例实测）

1. 过滤值**大小写敏感**，用数据里实际存储的值；管理台枚举键（如 `OPEN` / `VIP`）不等于数据值，用错会得到 0 条。
2. `/{id}` 只认 UUID；用业务单号（如 `SO202501001`）请走 `/one?filter={...}`。
3. `limit > 100` 直接 400。
4. 金额字段是字符串（如 `"1047.00"`），比较 / 求和前先转数字。
5. 单次响应过大会被上下文预算裁剪（列表按条截断，还会带 `truncated` 标记）——看起来像"数据不全"其实是自己一次要太多。**先用 `filter` 把范围缩小**（按状态 / 品类 / 会员）再取，别一上来就全表拉。
6. 业务错误也是 HTTP 200 + `code !== 200`；`http_request` 的返回体外层是 `{ok,status,body}`，业务信封在 `body` 里。
7. 重复请求同样的 URL 不会得到新结果；换参数或换服务才有意义。

## 5. 本应用口径（人工维护）

## 人工口径 · 奈丽运营业务（NLAPP）

> 本节由业务方维护，说明「数据怎么读、字段什么意思、常见问题怎么答」。上面的接口手册是机器生成的，接口有变动要重跑生成脚本；本节可手工改。

### 1. 只读原则

- 本助手面向**运营同学查询与解释数据**。所有写操作（改状态、发券、退款、调分、上下架）都不要直接调接口执行，只给建议和操作路径，让运营在页面上确认。
- 查不到数据就说查不到，不要用 `http_request` 去试未列出的地址，也不要直连数据库。

### 2. 主数据实体（`/api/v1/data/NLAPP/...`）

| 实体 | 路由 | 业务含义 | 关键字段 |
|---|---|---|---|
| 用户 | `account/User` | 小程序注册用户 | `nickname` 昵称、`phone` 手机号（脱敏展示）、`status` 状态、`created_at` 注册时间 |
| 十指档案 | `account/NailProfile` | 与用户 1:1 的甲型档案（用于定制甲片） | `user_id`、`status`、`device_type`（采集设备：ios/android/harmonyos/portable）、`fingers_text`（十指数组，单位 mm、弧度小数）、`synced_at` |
| 收货地址 | `account/Address` | 用户收货地址 | `province`/`city`/`district`/`detail`、`is_default` |
| 订单 | `trade/Order` | 小程序订单主表 | `order_no`、`user_id`、`status`、`payment_status`、`pay_amount`（实付，元）、`original_amount`、`coupon_amount`、`total_amount`、`paid_at`、`promised_ship_at`、`spec_text`（JSON 字符串：甲型/尺寸/贴纸等） |
| 订单明细 | `trade/OrderItem` | 订单内商品行 | `order_id`、`name`、`quantity`、`unit_price`、`amount` |
| 支付记录 | `trade/Payment` | 微信支付单 | `payment_no`、`order_id`、`status`、`amount_total`（**分**）、`transaction_id`、`paid_at`；开发环境可能有 `MOCK` 前缀的交易号 |
| 物流单 | `trade/Shipment` / `trade/Waybill` | 发货单 / 电子面单 | `carrier_name`、`tracking_no`、`status` |
| 生产任务 | `trade/ProductionJob` | 车间生产工单 | `job_no`、`order_id`、`status`（pending/queued/producing/quality_check/done/cancelled）、`started_at`、`finished_at` |
| 售后工单 | `trade/AfterSale` | 售后申请 | `type`、`status`、`description`、`created_at` |
| 退款申请 | `trade/RefundRequest` | 退款 | `refund_no`、`amount`、`status`、`reason` |
| 款式 | `content/Pattern` | 甲片款式 | `name`、`status`（published/draft/archived）、`price`、`tags`、`images` |
| 内容 | `content/Post` | 社区内容 | `title`、`status`、`channel`、`like_count`、`created_at` |
| 卡券 | `asset/Coupon` | 用户持有的券 | `code`、`status`（unused/used/expired）、`template_id`、`used_at`、`expire_at` |
| 卡券模板 | `asset/CouponTemplate` | 券的模板 | `name`、`type`、`value`、`total_stock`、`issued_count`、`start_at`/`end_at` |
| 积分流水 | `asset/PointsLedger` | 积分变动 | `user_id`、`change`（正负）、`balance_after`、`reason`、`created_at` |
| 金币流水 | `asset/CoinLedger` | 金币变动 | 同上口径 |
| 活动 | `growth/Activity` | 运营活动 | `name`、`status`、`start_at`/`end_at`、`join_count` |

> 真实字段以接口返回为准；上面只列回答问题时最常用的字段。**不要凭字段名猜含义**，拿不准就先查一条样本看清楚。

### 3. 状态口径（重要）

- 接口**写入**用平台枚举 code（大写，如 `PAID` / `PRODUCING`）；**读取**返回归一后的 value（小写，如 `paid` / `producing`）。
- `Order.status`：`pending_payment`（待支付）/ `paid`（已支付）/ `producing`（生产中）/ `shipped`（已发货）/ `completed`（已完成）/ `cancelled`（已取消）/ `closed`（已关闭）/ `after_sale`（售后中）。
- `Order.payment_status`：`unpaid` / `paid` / `partial`（部分退款）/ `refunded`。
- `Payment.status`：`pending` / `paying` / `success` / `closed` / `failed` / `refunded`。
- `ProductionJob.status`：`pending` / `queued` / `producing` / `quality_check` / `done` / `cancelled`。
- 历史数据里存在旧口径值（如 `in_production`、`usable`、`active`），读取时按上面归一口径理解；**不要**因为看到旧值就判定数据异常。

### 4. 计算口径

- **金额单位是元**（`pay_amount` 等）；`Payment.amount_total` 单位是**分**，展示要除以 100。
- **GMV / 销售额**：统计 `Order.payment_status` 为 `paid` 的订单 `pay_amount` 之和，按 `paid_at` 落在区间内（不是按 `created_at`）。
- **客单价** = GMV ÷ 已支付订单数；**转化率** = 已支付订单数 ÷ 创建订单数。
- **新增用户**：按 `User.created_at` 落在区间内计数。
- **待发货**：`Order.status = paid` 且没有对应 `Shipment`；**生产中**看 `Order.status = producing` 与 `ProductionJob.status`。
- **退款金额**：`Order.refund_amount` 累计；**退款率** = 退款订单数 ÷ 已支付订单数。
- 时间是 ISO8601（UTC 存储、+08:00 展示）。按天统计时以 **Asia/Shanghai** 的日期边界切分。

### 5. 常见问题的推荐解法

| 运营会怎么问 | 建议做法 |
|---|---|
| 本周新增了多少用户？ | `User` 按 `created_at` 区间计数（可用 `filter` + `limit=1` 只看 `pagination.total`） |
| 这个月卖了多少？ | `Order` 取 `payment_status=paid`，按 `paid_at` 区间汇总 `pay_amount` |
| 有多少待发货 / 生产中的订单？ | `Order` + `Shipment` / `ProductionJob` 关联判断 |
| 某订单现在到哪一步了？ | `Order` 单条 + `ProductionJob` + `Shipment` + `AfterSale` 串起来讲 |
| 卡券发了多少、核销多少？ | `Coupon` 按 `status` 分组，或 `CouponTemplate.issued_count` |
| 哪些款式卖得好？ | `OrderItem` 按 `name`/款式聚合件数，再关联 `Pattern` 拿款式信息 |
| 这个用户什么情况？ | `User` 单条 + `PointsLedger` 最近几条 + `Coupon` + `NailProfile` + 最近 `Order` |

### 6. 回答风格

- 先给结论（数字），再给口径（统计区间、过滤条件、口径说明），最后给明细或建议。
- 数字必须来自 Tool 结果，不要估算；数据量太大要看趋势时，先取分页 `pagination.total` 再做说明。
- 涉及用户隐私（手机号、地址）只在必要时给脱敏片段，不要整段抄出来。

