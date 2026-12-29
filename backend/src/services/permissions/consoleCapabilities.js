'use strict';

/**
 * user-only 管理台能力（L1）—— 与 `builtinApi/catalog.js` 的既有平台接口并列，
 * 但**不写入**该清单，因为它们不是可由应用令牌调用的 HTTP 平台接口，而是
 * 管理台路由 / 服务层的能力校验码（`console:*`）。
 *
 * 约定（契约 §2）：
 * - 全部 `adminCapability=true`、`appGrantable=false`；
 * - 后端校验码统一 `console:` 前缀；UI 操作入口是 `permissions` 表中的 BUTTON action，
 *   由依赖清单指向这里对应的 `console:*`；
 * - 初始开通来源仅由迁移/回填写入（duty system_admin / security_admin 等），不硬编码。
 */

const CONSOLE_CAPABILITIES = [
  {
    code: 'console:authorization:permission_grant:read',
    domain: 'authorization',
    name: '查看用户权限目录与已开通情况',
    description: '查看权限目录、按角色/用户查看有效权限与开通来源',
  },
  {
    code: 'console:authorization:permission_grant:update',
    domain: 'authorization',
    name: '开通 / 收回用户权限',
    description: '批量开通或收回菜单、操作、平台接口、业务 API 权限，并管理管理范围',
  },
  {
    code: 'console:application:create',
    domain: 'application',
    name: '创建应用',
    description: '创建平台应用（仅基础信息字段）',
  },
  {
    code: 'console:application:edit',
    domain: 'application',
    name: '编辑应用基础信息',
    description: '编辑平台应用基础信息（不含凭证、SSO、可绑定角色、权限）',
  },
  {
    code: 'console:application:delete',
    domain: 'application',
    name: '删除应用',
    description: '删除平台应用（受应用范围与应用权限上限约束）',
  },
  {
    code: 'console:application:credential',
    domain: 'application',
    name: '管理应用凭证',
    description: 'API 接入开关、App Key / Secret / Salt 生成与轮换',
  },
  {
    code: 'console:application:sso',
    domain: 'application',
    name: '管理应用 SSO',
    description: 'SSO / OIDC 配置（涉及统一密钥仍受凭证能力约束）',
  },
  {
    code: 'console:application:role_binding',
    domain: 'application',
    name: '管理应用可绑定角色',
    description: '配置应用可绑定的角色（application_roles）',
  },
  {
    code: 'console:application:permission:read',
    domain: 'application',
    name: '查看应用权限',
    description: '查看应用的业务 API / 平台接口 / 事件推送范围与历史豁免',
  },
  {
    code: 'console:application:permission:update',
    domain: 'application',
    name: '配置应用权限',
    description: '保存应用的业务 API / 平台接口 / 事件推送范围',
  },
  {
    code: 'console:application:permission:import',
    domain: 'application',
    name: '导入应用权限',
    description: '导入单应用 / 批量应用权限清单（受应用权限上限约束）',
  },
  {
    code: 'console:application:permission:export',
    domain: 'application',
    name: '导出应用权限',
    description: '导出单应用 / 批量应用权限清单',
  },
  {
    code: 'console:application:organization:read',
    domain: 'application',
    name: '查看应用组织范围',
    description: '查看应用绑定的可用组织范围',
  },
  {
    code: 'console:application:organization:manage',
    domain: 'application',
    name: '管理应用组织范围',
    description: '绑定 / 解绑组织、新建并绑定组织（写入还需 application:user_access）',
  },
  {
    code: 'console:application:user_access',
    domain: 'application',
    name: '管理应用用户访问影响',
    description: '变更应用业务 API 权限、组织范围绑定 / 解绑（影响 SSO 用户访问）',
  },
];

const CONSOLE_CAPABILITY_BY_CODE = CONSOLE_CAPABILITIES.reduce((acc, item) => {
  acc[item.code] = item;
  return acc;
}, {});

const CONSOLE_CAPABILITY_CODES = CONSOLE_CAPABILITIES.map((item) => item.code);

/**
 * UI 操作权限（BUTTON action code）→ 后端管理台能力校验码（console:*）。
 * 仅用于让 `requireConsoleCapability(actionCode)` / `hasCapability(userId, actionCode)`
 * 这类调用也能正确解析；正式依赖仍以 `user_permission_dependencies` 表为准。
 */
const UI_ACTION_TO_CONSOLE_CAPABILITY = Object.freeze({
  'application:create': 'console:application:create',
  'application:edit': 'console:application:edit',
  'application:delete': 'console:application:delete',
  'application:credential:manage': 'console:application:credential',
  'application:sso:manage': 'console:application:sso',
  'application:role_binding:manage': 'console:application:role_binding',
  'application:permission:read': 'console:application:permission:read',
  'application:permission:update': 'console:application:permission:update',
  'application:permission:import': 'console:application:permission:import',
  'application:permission:export': 'console:application:permission:export',
  'application:organization:read': 'console:application:organization:read',
  'application:organization:manage': 'console:application:organization:manage',
  'application:user_access:manage': 'console:application:user_access',
  'permission:grant': 'console:authorization:permission_grant:update',
});

function isConsoleCapabilityCode(code) {
  return typeof code === 'string' && code.startsWith('console:');
}

function getConsoleCapability(code) {
  return CONSOLE_CAPABILITY_BY_CODE[code] || null;
}

function listConsoleCapabilities() {
  return CONSOLE_CAPABILITIES;
}

/**
 * 把调用方传入的 code / action / 数组解析成 console:* 能力码列表。
 * 已是 console:* 的原样保留；UI action 查别名表；无法解析的原样返回（由调用方按普通 code 校验）。
 */
function resolveConsoleCapabilityCodes(input) {
  const raw = Array.isArray(input) ? input : [input];
  const result = [];
  const seen = new Set();
  for (const value of raw) {
    const code = typeof value === 'string' ? value.trim() : '';
    if (!code) continue;
    const mapped = UI_ACTION_TO_CONSOLE_CAPABILITY[code] || code;
    if (!seen.has(mapped)) {
      seen.add(mapped);
      result.push(mapped);
    }
  }
  return result;
}

module.exports = {
  CONSOLE_CAPABILITIES,
  CONSOLE_CAPABILITY_CODES,
  UI_ACTION_TO_CONSOLE_CAPABILITY,
  isConsoleCapabilityCode,
  getConsoleCapability,
  listConsoleCapabilities,
  resolveConsoleCapabilityCodes,
};
