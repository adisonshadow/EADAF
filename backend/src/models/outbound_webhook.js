const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/**
 * 外部 API 提交配置
 * 当绑定的业务 API 请求成功后，触发本配置：运行处置脚本转换数据 → HTTP 调用外部 API
 */
const OutboundWebhook = sequelize.define('OutboundWebhook', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  code: {
    type: DataTypes.STRING(255),
    allowNull: false,
    unique: true,
  },
  name: {
    type: DataTypes.STRING(128),
    allowNull: false,
  },
  description: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  status: {
    type: DataTypes.STRING(20),
    allowNull: false,
    defaultValue: 'draft',
  },
  trigger_type: {
    type: DataTypes.STRING(50),
    allowNull: false,
    defaultValue: 'api_hook',
  },
  trigger_api_service_id: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  trigger_api_service_code: {
    type: DataTypes.STRING(255),
    allowNull: true,
  },
  target_url: {
    type: DataTypes.TEXT,
    allowNull: false,
  },
  http_method: {
    type: DataTypes.STRING(10),
    allowNull: false,
    defaultValue: 'POST',
  },
  auth_type: {
    type: DataTypes.STRING(20),
    allowNull: false,
    defaultValue: 'none',
  },
  auth_send_mode: {
    type: DataTypes.STRING(20),
    allowNull: true,
  },
  auth_key_name: {
    type: DataTypes.STRING(128),
    allowNull: true,
  },
  auth_secret_enc: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  request_structure: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  request_example: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  transform_script: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  mock_data: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  response_config: {
    type: DataTypes.JSONB,
    allowNull: true,
  },
  /** 出站携带我方集成密钥：绑定的应用（多选），发送时按默认密钥注入请求头 */
  bound_application_ids: {
    type: DataTypes.JSONB,
    allowNull: false,
    defaultValue: [],
  },
  /**
   * 出站携带的「外部应用」集成密钥（third-party app key id）。
   * 旧字段 bound_application_ids（平台应用）仅保留兼容，运行时不再使用。
   */
  bound_integration_key_ids: {
    type: DataTypes.JSONB,
    allowNull: false,
    defaultValue: [],
  },
  /** 集密钥放置的请求头名（key_auth_mode=header 时生效），默认 X-API-Key */
  key_header_name: {
    type: DataTypes.STRING(64),
    allowNull: false,
    defaultValue: 'X-API-Key',
  },
  /** header：自定义头；bearer：Authorization: Bearer <key> */
  key_auth_mode: {
    type: DataTypes.STRING(24),
    allowNull: false,
    defaultValue: 'header',
  },
  version: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
  },
  published_at: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  created_at: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW,
  },
  updated_at: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW,
  },
}, {
  tableName: 'outbound_webhooks',
  schema: 'bizdata',
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  underscored: true,
});

module.exports = OutboundWebhook;
