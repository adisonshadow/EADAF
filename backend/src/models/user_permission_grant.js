const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const SCHEMA = require('./schemaName');

/**
 * 用户权限开通来源（v3）。
 *
 * 一行 = 某个权限项（scope_type + scope_code）对某个主体（all_users / role / user /
 * department / duty / app_bound_org）的授权。多个来源取并集；没有 deny。
 * `management_scope` 仅管理台能力（adminCapability）使用，缺省 = 全部。
 *
 * 唯一性由 SQL 迁移中的表达式唯一索引保证：
 *   (scope_type, scope_code, subject_type, subject_id, include_descendants,
 *    COALESCE(management_scope::text, ''))
 * 这里不声明 unique，避免 Sequelize sync 生成与表达式索引不一致的约束。
 */
const UserPermissionGrant = sequelize.define('UserPermissionGrant', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  scope_type: {
    type: DataTypes.STRING(32),
    allowNull: false,
  },
  scope_code: {
    type: DataTypes.STRING(160),
    allowNull: false,
  },
  subject_type: {
    type: DataTypes.STRING(32),
    allowNull: false,
  },
  subject_id: {
    type: DataTypes.STRING(160),
    allowNull: false,
    defaultValue: '',
  },
  include_descendants: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  },
  management_scope: {
    type: DataTypes.JSONB,
    allowNull: true,
    defaultValue: null,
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
  tableName: 'user_permission_grants',
  schema: SCHEMA,
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  underscored: true,
  indexes: [
    { fields: ['scope_type', 'scope_code'] },
    { fields: ['subject_type', 'subject_id'] },
  ],
});

module.exports = UserPermissionGrant;
