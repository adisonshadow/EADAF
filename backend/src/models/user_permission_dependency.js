const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const SCHEMA = require('./schemaName');

/**
 * 权限项依赖（v3）：被依赖的 UI 权限（MENU / BUTTON）→ 所需的平台接口权限（PLATFORM_API）。
 * 依赖清单随代码评审（`services/permissions/dependencies.js`），由迁移/回填写入本表；
 * 运行时以本表为准展开依赖闭包（最多 3 层、防循环）。
 */
const UserPermissionDependency = sequelize.define('UserPermissionDependency', {
  scope_type: {
    type: DataTypes.STRING(32),
    primaryKey: true,
    allowNull: false,
  },
  scope_code: {
    type: DataTypes.STRING(160),
    primaryKey: true,
    allowNull: false,
  },
  required_scope_type: {
    type: DataTypes.STRING(32),
    primaryKey: true,
    allowNull: false,
  },
  required_scope_code: {
    type: DataTypes.STRING(160),
    primaryKey: true,
    allowNull: false,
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
  tableName: 'user_permission_dependencies',
  schema: SCHEMA,
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  underscored: true,
});

module.exports = UserPermissionDependency;
