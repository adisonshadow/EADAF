const { Model, DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const SCHEMA = require('./schemaName');

/**
 * 开发者密钥（Developer Secret）。
 *
 * 面向开发 / 测试环境：给外部 AI Agent 或脚本一把可直接当 Bearer 使用的长期凭据，
 * 拥有全部内置 API 权限。明文只在创建时返回一次，库里只存 SHA-256。
 */
class DeveloperSecret extends Model {}

DeveloperSecret.init({
  secret_id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
    comment: '开发者密钥ID',
  },
  name: {
    type: DataTypes.STRING(100),
    allowNull: false,
    comment: '密钥名称（创建时由用户填写）',
  },
  secret_hash: {
    type: DataTypes.STRING(64),
    allowNull: false,
    unique: true,
    comment: '密钥明文的 SHA-256（十六进制），不保存明文',
  },
  secret_prefix: {
    type: DataTypes.STRING(32),
    allowNull: false,
    comment: '可展示的密钥前缀，便于识别是哪一把',
  },
  status: {
    type: DataTypes.STRING(20),
    allowNull: false,
    defaultValue: 'ACTIVE',
    validate: {
      isIn: [['ACTIVE', 'DISABLED']],
    },
    comment: '状态：ACTIVE-可用, DISABLED-已禁用',
  },
  created_by: {
    type: DataTypes.UUID,
    allowNull: true,
    comment: '创建人用户ID',
  },
  created_by_name: {
    type: DataTypes.STRING(100),
    allowNull: true,
    comment: '创建人名称快照',
  },
  last_used_at: {
    type: DataTypes.DATE,
    allowNull: true,
    comment: '最近一次使用时间',
  },
}, {
  sequelize,
  modelName: 'DeveloperSecret',
  tableName: 'developer_secrets',
  schema: SCHEMA,
  timestamps: true,
  underscored: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
});

module.exports = DeveloperSecret;
