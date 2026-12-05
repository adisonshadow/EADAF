#!/usr/bin/env node
'use strict';

/**
 * backend/scripts/set-initial-admin-password.js
 *
 * 首次安装时给内置超级管理员 admin 设置随机初始口令，并置 must_change_password=true。
 * 由 eadaf-runtime/install.sh 在平台健康检查通过后调用（容器内执行）：
 *
 *   node scripts/set-initial-admin-password.js <password>
 *
 * 安全约束：
 *   - 只在 admin 仍使用 superadmin.sql 的种子默认哈希时生效；
 *     管理员改过密码后再次执行会跳过并退出 0（重复安装 / 升级安全）。
 *   - 不打印口令本身，只打印结果。
 *   - 同时补齐 SUPER_ADMIN 角色与 admin 的 user_roles 绑定（缺失才补），不动其它用户。
 */

// superadmin.sql 里 admin 的种子哈希（口令 123456）。仅用于识别“尚未初始化过”。
const SEED_ADMIN_PASSWORD_HASH = '$2a$10$8c90r1pL61cViUzyWnGb.OesyqAoTSuWf6pfWVhSBVvaNFnuJko9.';
const SUPER_ADMIN_ROLE_ID = '10000000-0000-0000-0000-000000000001';
const SUPER_ADMIN_ROLE_CODE = 'SUPER_ADMIN';
const ADMIN_USERNAME = 'admin';
const MIN_PASSWORD_LENGTH = 8;

function log(message) {
  console.log(`[set-initial-admin-password] ${message}`);
}

async function ensureSuperAdminRole(Role, UserRole, userId) {
  let role = await Role.findByPk(SUPER_ADMIN_ROLE_ID);
  if (!role) {
    role = await Role.findOne({ where: { code: SUPER_ADMIN_ROLE_CODE } });
  }
  if (!role) {
    role = await Role.create({
      role_id: SUPER_ADMIN_ROLE_ID,
      role_name: '超级管理员',
      code: SUPER_ADMIN_ROLE_CODE,
      description: '系统最高权限角色',
      status: 'ACTIVE',
    });
    log('已补建 SUPER_ADMIN 角色');
  }

  const [, created] = await UserRole.findOrCreate({
    where: { user_id: userId, role_id: role.role_id },
    defaults: { user_id: userId, role_id: role.role_id },
  });
  if (created) {
    log('已补建 admin -> SUPER_ADMIN 角色绑定');
  }
}

async function main() {
  const password = process.argv[2] || '';
  // 参数不合法时在加载数据库模型之前就退出，避免无意义的连库动作。
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH || !password.trim()) {
    console.error(`[set-initial-admin-password] 用法: node scripts/set-initial-admin-password.js <password>（至少 ${MIN_PASSWORD_LENGTH} 位）`);
    process.exitCode = 2;
    return;
  }

  const bcrypt = require('bcryptjs');
  const config = require('../src/config');
  const { sequelize, User, Role, UserRole } = require('../src/models');
  try {
    const admin = await User.findOne({ where: { username: ADMIN_USERNAME } });
    if (!admin) {
      console.error('[set-initial-admin-password] 未找到 admin 用户（数据库可能尚未初始化），已跳过');
      process.exitCode = 2;
      return;
    }

    // 已经是管理员自己改过的密码：绝不覆盖，保证重复安装 / 升级安全。
    if (admin.password_hash !== SEED_ADMIN_PASSWORD_HASH) {
      log('admin 密码已初始化过，跳过');
      return;
    }

    const saltRounds = config.api.security.bcryptSaltRounds || 12;
    const passwordHash = await bcrypt.hash(password, saltRounds);
    await admin.update({
      password_hash: passwordHash,
      must_change_password: true,
      last_password_updated: new Date(),
    });

    await ensureSuperAdminRole(Role, UserRole, admin.user_id);
    log('OK: 已设置 admin 初始口令，并要求首次登录修改密码');
  } finally {
    try {
      await sequelize.close();
    } catch {
      // 连接已关闭 / 未建立时忽略
    }
  }
}

main().catch((error) => {
  console.error('[set-initial-admin-password] 执行失败:', error.message);
  process.exitCode = 1;
});
