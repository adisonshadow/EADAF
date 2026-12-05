import { PageContainer } from '@ant-design/pro-components';
import React from 'react';
import { DeveloperSecretTab } from '../Settings/DeveloperSecretTab';

/**
 * 系统运维 → 开发者密钥。
 *
 * 从「系统设置」的 Tab 提为独立页面：它是面向开发 / 测试环境的凭据工具，
 * 不属于"系统全局开关"。生产系统建议保持关闭。
 */
const DeveloperSecretPage: React.FC = () => {
  return (
    <PageContainer title="开发者密钥">
      <DeveloperSecretTab />
    </PageContainer>
  );
};

export default DeveloperSecretPage;
