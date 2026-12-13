const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const SCHEMA = require('./schemaName');

/**
 * 组织（部门）↔ 平台应用 绑定关系。
 *
 * 语义：一个组织可绑定多个平台应用；一旦绑定，只有该组织（含下级部门）的成员
 * 才能通过 SSO 进入该应用，超级管理员不受限制。应用令牌（应用自身鉴权）不在此限制内。
 */
const DepartmentApplication = sequelize.define('DepartmentApplication', {
  department_id: {
    type: DataTypes.UUID,
    primaryKey: true,
    allowNull: false,
  },
  application_id: {
    type: DataTypes.UUID,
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
  tableName: 'department_applications',
  schema: SCHEMA,
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
});

module.exports = DepartmentApplication;
