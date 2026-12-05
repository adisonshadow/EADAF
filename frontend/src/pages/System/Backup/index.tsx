import { PageContainer } from '@ant-design/pro-components';
import React from 'react';
import { BackupSettingsTab } from '../Settings/tabs';

/**
 * 系统运维 → 数据备份。
 *
 * 从「系统设置」的 Tab 提为独立页面：备份 / 恢复是平台级运维操作（含高危的整库恢复），
 * 和"全局开关"不是一类东西。三员模式下仅系统管理员可操作。
 */
const DataBackupPage: React.FC = () => {
  return (
    <PageContainer title="数据备份">
      <BackupSettingsTab />
    </PageContainer>
  );
};

export default DataBackupPage;
