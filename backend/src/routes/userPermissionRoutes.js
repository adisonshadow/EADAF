'use strict';

const Router = require('koa-router');
const auth = require('../middlewares/auth');
const requireConsoleCapability = require('../middlewares/requireConsoleCapability');
const UserPermissionController = require('../controllers/userPermissionController');

const router = new Router();

// 当前用户权限（用户令牌；应用令牌由 controller 拒绝）
// 挂在 userPermissionRoutes 以避免与 authRoutes/authController 并行改动冲突。
router.get('/api/v1/auth/me/permissions', auth, UserPermissionController.getMyPermissions);

// 权限目录 / 有效权限查看：需要 read 能力（或 superadmin）
// 业务 API 分组汇总：与 catalog 同权限（多级懒加载第一、二层），路由声明放在 catalog 前
router.get(
  '/api/v1/user-permissions/catalog/business-groups',
  auth,
  requireConsoleCapability('console:authorization:permission_grant:read'),
  UserPermissionController.getBusinessGroups,
);
router.get(
  '/api/v1/user-permissions/catalog',
  auth,
  requireConsoleCapability('console:authorization:permission_grant:read'),
  UserPermissionController.getCatalog,
);
router.get(
  '/api/v1/user-permissions/effective',
  auth,
  requireConsoleCapability('console:authorization:permission_grant:read'),
  UserPermissionController.getEffective,
);

// 批量增量开通 / 收回：需要 update 能力（或 superadmin）
router.post(
  '/api/v1/user-permissions/grants/batch',
  auth,
  requireConsoleCapability('console:authorization:permission_grant:update'),
  UserPermissionController.applyGrantChanges,
);

module.exports = router;
