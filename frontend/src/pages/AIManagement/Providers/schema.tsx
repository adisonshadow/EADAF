import type { ProColumns } from '@ant-design/pro-components';
import { Tag, Typography } from 'antd';
import { readBrowserProviderApiKey } from '@eadaf/ai-base';
import { maskSecret } from '@/utils/secretMask';

const { Text } = Typography;

export const providerTableColumns: ProColumns<API.AdminProvider>[] = [
  {
    title: '名称',
    dataIndex: 'name',
    width: 140,
  },
  {
    title: 'Slug',
    dataIndex: 'slug',
    copyable: true,
    width: 140,
  },
  {
    title: 'Base URL',
    dataIndex: 'baseUrl',
    ellipsis: true,
    width: 220,
  },
  {
    title: '适配器',
    dataIndex: 'adapterType',
    width: 160,
  },
  {
    title: 'API Key',
    dataIndex: 'apiKeySet',
    width: 160,
    render: (_, record) => {
      if (record.apiKeyStorage === 'browser') {
        const masked = maskSecret(readBrowserProviderApiKey(record.id));
        return masked
          ? <Text code>{masked}</Text>
          : <Tag color="warning">浏览器未保存</Tag>;
      }
      if (record.apiKeyMasked) {
        return <Text code>{record.apiKeyMasked}</Text>;
      }
      return (
        <Tag color={record.apiKeySet ? 'success' : 'default'}>
          {record.apiKeySet ? '已配置' : '未配置'}
        </Tag>
      );
    },
  },
  {
    title: '状态',
    dataIndex: 'isActive',
    width: 90,
    valueType: 'select',
    valueEnum: {
      true: { text: '启用', status: 'Success' },
      false: { text: '停用', status: 'Default' },
    },
  },
  {
    title: '更新时间',
    dataIndex: 'updatedAt',
    valueType: 'dateTime',
    width: 180,
  },
];
