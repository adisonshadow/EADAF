const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const SCHEMA = require('./schemaName');

/**
 * 应用权限（v3）：应用身份（应用 Token）可调用的 scope 白名单。
 *
 * - scope_type: BUSINESS_API | PLATFORM_API | OUTBOUND_WEBHOOK
 * - legacy_exempt: 迁移自旧 `builtin_api_scope` 且被新策略判为 appGrantable=false 的存量授权；
 *   继续生效但不得新增/导入，含该标记的应用由 R0 管理。
 * - 系统内置应用 EADAF 不落表，判定时短路为全部权限。
 */
const ApplicationPermission = sequelize.define('ApplicationPermission', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  application_id: {
    type: DataTypes.UUID,
    allowNull: false,
  },
  scope_type: {
    type: DataTypes.STRING(32),
    allowNull: false,
  },
  scope_code: {
    type: DataTypes.STRING(160),
    allowNull: false,
  },
  legacy_exempt: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  },
  created_by: {
    type: DataTypes.UUID,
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
  tableName: 'application_permissions',
  schema: SCHEMA,
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  underscored: true,
  indexes: [
    { unique: true, fields: ['application_id', 'scope_type', 'scope_code'] },
    { fields: ['scope_type', 'scope_code'] },
  ],
});

module.exports = ApplicationPermission;
