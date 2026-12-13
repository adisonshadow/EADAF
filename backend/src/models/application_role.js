const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const SCHEMA = require('./schemaName');

/**
 * 应用可绑定角色：业务应用创建/编辑用户时，只能从这些角色里选。
 * 例如 PCS 只绑定 pcs:admin / pcs:quality / pcs:operator / pcs:viewer。
 */
const ApplicationRole = sequelize.define('ApplicationRole', {
  application_id: {
    type: DataTypes.UUID,
    primaryKey: true,
    allowNull: false,
  },
  role_id: {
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
  tableName: 'application_roles',
  schema: SCHEMA,
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
});

module.exports = ApplicationRole;
