const { Model, DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const SCHEMA = require('./schemaName');

/**
 * 第三方集成密钥（Integration Key）。
 *
 * 面向外部厂商/第三方系统的长效凭据：绑定一个应用（application_id 为授权枢轴），
 * 只能调「允许的第三方应用」包含该密钥的 API 服务与来源白名单内的采集管道。
 *
 * 双份存储：
 * - key_hash：SHA-256，鉴权高频路径使用，鉴权时不解密；
 * - key_enc ：AES-256-GCM 密文，仅超级管理员查看明文与出站推送注入时解密。
 */
class IntegrationKey extends Model {}

IntegrationKey.init({
  key_id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
    comment: '集成密钥ID',
  },
  application_id: {
    type: DataTypes.UUID,
    allowNull: false,
    comment: '归属应用：授权判定的唯一枢轴',
  },
  code: {
    type: DataTypes.STRING(64),
    allowNull: false,
    unique: true,
    comment: '稳定标识，用于日志与引用',
  },
  name: {
    type: DataTypes.STRING(100),
    allowNull: false,
    comment: '密钥名称（展示用）',
  },
  key_hash: {
    type: DataTypes.CHAR(64),
    allowNull: false,
    unique: true,
    comment: '密钥明文的 SHA-256（十六进制），鉴权用',
  },
  key_enc: {
    type: DataTypes.TEXT,
    allowNull: false,
    comment: '密钥明文的 AES-256-GCM 密文，仅供超管查看与出站注入',
  },
  key_prefix: {
    type: DataTypes.STRING(32),
    allowNull: false,
    comment: '掩码展示前缀',
  },
  key_suffix: {
    type: DataTypes.STRING(8),
    allowNull: false,
    comment: '掩码展示尾 4 位',
  },
  status: {
    type: DataTypes.STRING(20),
    allowNull: false,
    defaultValue: 'ACTIVE',
    validate: {
      isIn: [['ACTIVE', 'DISABLED']],
    },
    comment: 'ACTIVE-可用, DISABLED-已禁用',
  },
  is_default: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
    comment: '该应用的默认密钥；每应用至多一把',
  },
  expires_at: {
    type: DataTypes.DATE,
    allowNull: true,
    comment: '过期时间；为空表示长期有效',
  },
  rate_limit_per_min: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 600,
    comment: '每分钟调用上限',
  },
  remark: {
    type: DataTypes.STRING(255),
    allowNull: true,
    comment: '备注',
  },
  last_used_at: {
    type: DataTypes.DATE,
    allowNull: true,
    comment: '最近一次使用时间',
  },
  last_used_ip: {
    type: DataTypes.STRING(64),
    allowNull: true,
    comment: '最近一次调用来源 IP',
  },
  last_revealed_at: {
    type: DataTypes.DATE,
    allowNull: true,
    comment: '最近一次查看明文时间',
  },
  last_revealed_by: {
    type: DataTypes.UUID,
    allowNull: true,
    comment: '最近一次查看明文的用户ID',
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
}, {
  sequelize,
  modelName: 'IntegrationKey',
  tableName: 'integration_keys',
  schema: SCHEMA,
  timestamps: true,
  underscored: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
});

module.exports = IntegrationKey;
