/**
 * 全站导航菜单树 —— 菜单的唯一事实源。
 *
 * 设计（见 docs/导航与功能划分重构方案.md）：
 * - 菜单不再由 URL 前缀派生：分组、顺序、标签都在这里显式声明；
 * - `path` 只决定点开去哪，与分组解耦（例如「应用接入」「文件存储」各自一级）；
 * - 可见性挂在节点上：`menuCode`（菜单权限码，缺省继承父节点）、
 *   `requiresFeature`（功能开关 / 环境）、`duty`（三员职责，缺省继承父节点）；
 * - 路由守卫继续复用 `threeMemberRules` 的职责语义（见 utils/threeMember.ts）。
 *
 * 注意：改这里必须同步页头文案与 docs（方案 3.6「改名不是只改菜单」）。
 */

/** 菜单图标名 → AppLayout 的 iconMap（字符串便于本文件保持纯数据、可被 node 脚本引用） */
export type MenuIconName =
  | 'HomeOutlined'
  | 'TeamOutlined'
  | 'AuditOutlined'
  | 'PartitionOutlined'
  | 'FolderOutlined'
  | 'HeartOutlined'
  | 'DatabaseOutlined'
  | 'ApiOutlined'
  | 'DeploymentUnitOutlined'
  | 'RobotOutlined'
  | 'SettingOutlined'
  | 'SafetyCertificateOutlined'
  | 'UserOutlined'
  | 'CloudSyncOutlined'
  | 'SwapOutlined'
  | 'CloudUploadOutlined'
  | 'BuildOutlined';

/** 依赖的系统功能 / 环境；不满足时整项不渲染 */
export type MenuFeature = 'metadataEnabled' | 'threeMemberEnabled' | 'devMode';

/** 三员职责（与 backend/src/services/system/threeMemberRules.js 对齐） */
export type MenuDuty = 'business' | 'system_admin' | 'security_admin' | 'auditor';

export interface MenuNode {
  /** 稳定标识（不随 URL 变），用于菜单 key、权限码缺省值和日志 */
  key: string;
  label: string;
  icon?: MenuIconName;
  /** 叶子必填；分组可省略（分组只负责展开） */
  path?: string;
  /** 菜单权限码；缺省继承父节点 */
  menuCode?: string;
  requiresFeature?: MenuFeature;
  /** 三员开启时允许看到本节点的职责；缺省继承父节点，根缺省 ["business"] */
  duty?: MenuDuty[];
  children?: MenuNode[];
}

/**
 * 一级 8 个（三员开启时 9 个）。
 * 顺序 = 工作台 → 数据 → 接口 → 应用 → 文件 → AI → 身份 → 运维。
 */
export const EADAF_MENU: MenuNode[] = [
  {
    key: 'home',
    label: '工作台',
    icon: 'HomeOutlined',
    path: '/dashboard',
    // 四种身份（含三员）都可见；工作台内容按权限裁剪
    duty: ['business', 'system_admin', 'security_admin', 'auditor'],
  },
  {
    key: 'data',
    label: '数据开发',
    icon: 'DatabaseOutlined',
    menuCode: 'business_data:manage',
    children: [
      { key: 'data.model', label: '数据模型', path: '/business_data/model-design' },
      {
        key: 'data.connection',
        label: '数据库连接',
        path: '/business_data/database-connections',
        // 三员模式下系统管理员只保留这一个业务入口（与 threeMemberRules 的既有约定一致）
        duty: ['business', 'system_admin'],
      },
      { key: 'data.materialize', label: '物化执行', path: '/business_data/materialization/execute' },
      { key: 'data.tables', label: '物化表', path: '/business_data/database' },
      { key: 'data.metrics', label: '指标管理', path: '/business_data/metrics' },
      {
        key: 'data.standards',
        label: '数据标准',
        path: '/business_data/data-standards',
        requiresFeature: 'metadataEnabled',
      },
      {
        key: 'data.metadata',
        label: '元数据目录',
        path: '/business_data/metadata',
        requiresFeature: 'metadataEnabled',
      },
    ],
  },
  {
    key: 'api',
    label: 'API 与集成',
    icon: 'ApiOutlined',
    menuCode: 'api_services:manage',
    children: [
      { key: 'api.services', label: 'API 服务', path: '/api_services/list' },
      { key: 'api.collection', label: '采集管道', path: '/api_services/collection-pipelines' },
      { key: 'api.outbound', label: '推送外部', path: '/api_services/outbound-webhooks' },
      { key: 'api.hooks', label: '事件钩子', path: '/api_services/hooks' },
    ],
  },
  {
    key: 'app',
    label: '平台应用',
    icon: 'PartitionOutlined',
    menuCode: 'service_provider:manage',
    path: '/service_provider',
  },
  {
    key: 'files',
    label: '文件存储',
    icon: 'FolderOutlined',
    menuCode: 'file_storage:manage',
    children: [
      { key: 'files.buckets', label: '存储桶', path: '/file_storage/buckets' },
      { key: 'files.browser', label: '文件管理', path: '/file_storage/browser' },
    ],
  },
  {
    key: 'ai',
    label: 'AI 能力',
    icon: 'RobotOutlined',
    menuCode: 'ai_management:manage',
    children: [
      { key: 'ai.providers', label: '模型服务商', path: '/ai_management/providers' },
      { key: 'ai.models', label: 'AI 模型', path: '/ai_management/models' },
      { key: 'ai.tools', label: '工具', path: '/ai_management/tools' },
      { key: 'ai.skills', label: '技能', path: '/ai_management/skills' },
      { key: 'ai.logs', label: 'AI 请求日志', path: '/ai_management/request-logs' },
      { key: 'ai.chat', label: '对话调试', path: '/ai_management/chat-demo' },
    ],
  },
  {
    key: 'iam',
    label: '身份与权限',
    icon: 'TeamOutlined',
    children: [
      {
        key: 'iam.users',
        label: '用户管理',
        path: '/member_org/member',
        menuCode: 'member_org:manage',
        duty: ['system_admin', 'security_admin'],
      },
      {
        key: 'iam.org',
        label: '组织架构',
        path: '/member_org/organization',
        menuCode: 'member_org:manage',
        duty: ['system_admin', 'security_admin'],
      },
      {
        key: 'iam.roles',
        label: '角色管理',
        path: '/member_org/role',
        menuCode: 'permissions:manage',
        duty: ['system_admin', 'security_admin'],
      },
      {
        key: 'iam.menus',
        label: '菜单权限',
        path: '/permissions/menu',
        menuCode: 'permissions:manage',
        duty: ['system_admin', 'security_admin'],
      },
      {
        key: 'iam.actions',
        label: '操作权限',
        path: '/permissions/button',
        menuCode: 'permissions:manage',
        duty: ['system_admin', 'security_admin'],
      },
      {
        key: 'iam.apis',
        label: '平台接口权限',
        path: '/permissions/api',
        menuCode: 'permissions:manage',
        duty: ['system_admin', 'security_admin'],
      },
    ],
  },
  {
    key: 'ops',
    label: '系统运维',
    icon: 'SettingOutlined',
    menuCode: 'system:manage',
    children: [
      {
        key: 'ops.settings',
        label: '系统设置',
        path: '/system/settings',
        duty: ['system_admin', 'security_admin'],
      },
      {
        key: 'ops.devSecret',
        label: '开发者密钥',
        path: '/system/developer-secret',
        duty: ['system_admin', 'security_admin'],
      },
      {
        key: 'ops.integrationKey',
        label: '外部应用和密钥',
        path: '/system/integration-key',
        duty: ['system_admin', 'security_admin'],
      },
      
      // 数据迁移与打包四项：顺序固定为
      // 平台数据导出/导入 → 应用数据导出/导入 → 平台打包 → 应用打包。
      // 二级菜单的 icon 会被 ProLayout 默认丢掉，由 AppLayout.menuItemRender 补渲染；
      // 顺序与图标回归见 ai/semanticRoutes.verify.ts。
      {
        key: 'ops.platformData',
        label: '平台数据导出/导入',
        path: '/app_deployment/platform-data',
        icon: 'CloudSyncOutlined',
        menuCode: 'app_deployment:manage',
      },
      {
        key: 'ops.appData',
        label: '应用数据导出/导入',
        path: '/app_deployment/app-data',
        icon: 'SwapOutlined',
        menuCode: 'app_deployment:manage',
      },
      {
        key: 'ops.packPlatform',
        label: '平台打包',
        path: '/app_deployment/publish-platform',
        icon: 'CloudUploadOutlined',
        menuCode: 'app_deployment:manage',
        // requiresFeature: 'devMode',
      },
      {
        key: 'ops.packApp',
        label: '应用打包',
        path: '/app_deployment/publish-app',
        icon: 'BuildOutlined',
        menuCode: 'app_deployment:manage',
       // requiresFeature: 'devMode',
      },

      {
        key: 'ops.backup',
        label: '数据备份',
        path: '/system/backup',
        duty: ['system_admin', 'security_admin'],
      },
      { key: 'ops.logs', label: '操作日志', path: '/system/operation-logs', duty: ['auditor'] },
      { key: 'ops.health', label: '系统健康', path: '/system/health', duty: ['auditor'] },
    ],
  },
  {
    key: 'three',
    label: '三员',
    icon: 'SafetyCertificateOutlined',
    menuCode: 'three_member:manage',
    requiresFeature: 'threeMemberEnabled',
    children: [
      {
        key: 'three.approvals',
        label: '审批',
        path: '/three_member/approvals',
        duty: ['security_admin'],
      },
      {
        key: 'three.audit',
        label: '三员审计',
        path: '/three_member/audit',
        duty: ['auditor'],
      },
    ],
  },
];

/** 按 key 找节点（调试 / 单测用） */
export function findMenuNode(key: string, nodes: MenuNode[] = EADAF_MENU): MenuNode | undefined {
  for (const node of nodes) {
    if (node.key === key) return node;
    if (node.children?.length) {
      const found = findMenuNode(key, node.children);
      if (found) return found;
    }
  }
  return undefined;
}
