import { PageContainer } from '@ant-design/pro-components';
import { Tabs } from 'antd';
import React from 'react';
import { ApiServiceSettingsTab, GeneralSettingsTab } from './tabs';

/**
 * 系统设置：只保留"平台级全局设置"。
 *
 * 已迁出（到「系统运维」独立页面）：
 * - 开发者密钥 → 系统运维 → 开发者密钥
 * - 备份 / 恢复 → 系统运维 → 数据备份
 *
 * 仍在「通用」里的对象级配置（文件存储、日志滚动）计划后续跟随对象页（见方案 3.1 原则 4）：
 * 文件存储 → 存储桶页；日志滚动 → 操作日志页。API 服务参数 → API 服务页。
 */
const SystemSettingsPage: React.FC = () => {
  return (
    <PageContainer title={<></>}>
      <Tabs
        items={[
          {
            key: 'general',
            label: '通用',
            children: <GeneralSettingsTab />,
          },
          {
            key: 'api-service',
            label: 'API 服务',
            children: <ApiServiceSettingsTab />,
          },
        ]}
      />
    </PageContainer>
  );
};

export default SystemSettingsPage;
