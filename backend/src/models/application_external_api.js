const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/**
 * 应用外部接口登记。
 *
 * 平台 API 文档只能自动收录「平台内的资源」（业务 API / 内置 API / 采集 API）。
 * 应用自己实现并托管的接口（例如 BFF 的集成接口）无法被平台发现，因此在应用详情里
 * 结构化登记：路径、方法、服务地址、鉴权说明、请求/响应示例，随后进入公开文档的
 * 「外部接口」Tab 与 apis.json。
 */
const ApplicationExternalApi = sequelize.define('ApplicationExternalApi', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  application_id: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  method: {
    type: DataTypes.STRING(10),
    allowNull: false,
  },
  path: {
    type: DataTypes.STRING(512),
    allowNull: false,
    comment: '接口路径，以 / 开头；path 参数用 {name}',
  },
  base_url: {
    type: DataTypes.STRING(512),
    allowNull: false,
    comment: '对外服务地址，如 https://api.example.com',
  },
  summary: {
    type: DataTypes.STRING(200),
    allowNull: false,
  },
  description: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  auth_type: {
    type: DataTypes.STRING(24),
    allowNull: false,
    defaultValue: 'integration_key',
    comment: 'integration_key=第三方集成密钥；bearer=固定 token；none=公开',
  },
  auth_note: {
    type: DataTypes.STRING(500),
    allowNull: true,
    comment: '鉴权说明（展示给调用方）',
  },
  tags: {
    type: DataTypes.JSONB,
    allowNull: false,
    defaultValue: [],
  },
  request_schema: {
    type: DataTypes.JSONB,
    allowNull: true,
  },
  response_schema: {
    type: DataTypes.JSONB,
    allowNull: true,
  },
  request_example: {
    type: DataTypes.JSONB,
    allowNull: true,
  },
  response_example: {
    type: DataTypes.JSONB,
    allowNull: true,
  },
  status: {
    type: DataTypes.STRING(16),
    allowNull: false,
    defaultValue: 'enabled',
    comment: 'enabled=在文档中展示；disabled=不展示',
  },
  sort_order: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
  },
  created_by: {
    type: DataTypes.UUID,
    allowNull: true,
  },
}, {
  sequelize,
  modelName: 'ApplicationExternalApi',
  tableName: 'application_external_apis',
  schema: 'bizdata',
  timestamps: true,
  underscored: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
});

module.exports = ApplicationExternalApi;
