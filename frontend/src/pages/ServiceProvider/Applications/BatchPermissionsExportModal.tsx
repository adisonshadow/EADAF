import { DownloadOutlined } from '@ant-design/icons';
import { Alert, Button, Modal, Space, Table, Tag, Typography } from 'antd';
import { message } from '@/utils/antdAppApis';
import React, { useEffect, useMemo, useState } from 'react';
import { getApplications } from '@/services/EADAF/api/applications';
import { postApplicationsPermissionsExportBlob } from '@/services/EADAF/api/applicationPermissions';
import { isApiSuccess, parseApiListResponse } from '@/utils/apiResponse';
import { APPLICATION_PERMISSION_BATCH_EXPORT_KIND } from '@/services/EADAF/api/applicationPermissions';
import { SYSTEM_APPLICATION_CODE } from './Schemas';
import {
  buildBatchPermissionsExportFileName,
  extractBlobErrorMessage,
  savePermissionExportBlob,
} from './permissionUtils';

interface BatchPermissionsExportModalProps {
  open: boolean;
  onClose: () => void;
}

type BatchAppRecord = API.Application & { application_id: string };

const { Text } = Typography;

const BatchPermissionsExportModal: React.FC<BatchPermissionsExportModalProps> = ({
  open,
  onClose,
}) => {
  const [applications, setApplications] = useState<BatchAppRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setApplications([]);
    setSelectedKeys([]);
    getApplications({ page: 1, size: -1 })
      .then((response) => {
        if (cancelled) return;
        if (!isApiSuccess(response)) {
          setLoadError((response as { message?: string }).message || '加载应用列表失败');
          return;
        }
        const { items } = parseApiListResponse<API.Application>(response);
        const records = items
          .filter((item) => !!item.application_id)
          .map((item) => ({ ...item, application_id: item.application_id as string }));
        setApplications(records);
        // 默认全选（系统内置应用不可选，不参与导入/导出）
        setSelectedKeys(
          records
            .filter((item) => item.code !== SYSTEM_APPLICATION_CODE)
            .map((item) => item.application_id),
        );
      })
      .catch((error) => {
        if (cancelled) return;
        setLoadError(
          (error as { message?: string })?.message || '加载应用列表失败',
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const selectableApplications = useMemo(
    () => applications.filter((item) => item.code !== SYSTEM_APPLICATION_CODE),
    [applications],
  );

  const selectedIdSet = useMemo(() => new Set(selectedKeys), [selectedKeys]);
  const selectedCount = useMemo(
    () => selectableApplications.filter((item) => selectedIdSet.has(item.application_id)).length,
    [selectableApplications, selectedIdSet],
  );

  const handleExport = async () => {
    if (!selectedCount) {
      message.warning('请至少选择一个应用');
      return;
    }
    setExporting(true);
    try {
      const ids = selectableApplications
        .filter((item) => selectedIdSet.has(item.application_id))
        .map((item) => item.application_id);
      const blob = await postApplicationsPermissionsExportBlob(ids);
      const parsed = await savePermissionExportBlob(blob, {
        fallbackName: buildBatchPermissionsExportFileName(),
        kindPrefix: APPLICATION_PERMISSION_BATCH_EXPORT_KIND,
      });
      const skipped = Array.isArray(parsed?.skipped) ? parsed.skipped : [];
      if (skipped.length) {
        const skippedText = skipped
          .map((item) => {
            const record = item as { code?: string; reason?: string };
            return [record.code, record.reason].filter(Boolean).join('：');
          })
          .filter(Boolean)
          .join('；');
        message.warning(
          `已导出，但有 ${skipped.length} 个应用被跳过${skippedText ? `：${skippedText}` : ''}`,
        );
      } else {
        message.success(`已导出 ${ids.length} 个应用的权限，文件开始下载`);
      }
      onClose();
    } catch (error) {
      message.error(await extractBlobErrorMessage(error, '批量导出应用权限失败'));
    } finally {
      setExporting(false);
    }
  };

  const footer = [
    <Button key="cancel" onClick={onClose} disabled={exporting}>
      取消
    </Button>,
    <Button
      key="export"
      type="primary"
      icon={<DownloadOutlined />}
      loading={exporting}
      disabled={loading || !!loadError || selectedCount === 0}
      onClick={() => void handleExport()}
    >
      导出权限{selectedCount ? `（${selectedCount} 个应用）` : ''}
    </Button>,
  ];

  return (
    <Modal
      open={open}
      title="批量导出应用权限"
      width={820}
      onCancel={() => {
        if (!exporting) onClose();
      }}
      footer={footer}
      maskClosable={false}
      destroyOnHidden
      centered
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12 }}
        message="选择应用（或全选）后导出"
        description="导出文件只包含应用身份权限（业务数据 API / 平台接口 / 事件推送 code），不包含用户权限、组织范围、SSO 配置、密钥、数据范围与启用状态。系统内置应用 EADAF 不参与导入 / 导出。"
      />
      {loadError ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message="加载应用列表失败"
          description={loadError}
        />
      ) : null}
      <Space style={{ marginBottom: 8 }} wrap>
        <Button
          size="small"
          disabled={loading || selectableApplications.length === 0}
          onClick={() =>
            setSelectedKeys(selectableApplications.map((item) => item.application_id))
          }
        >
          全选
        </Button>
        <Button
          size="small"
          disabled={loading || selectedCount === 0}
          onClick={() => setSelectedKeys([])}
        >
          清空
        </Button>
        <Text type="secondary">
          已选择 {selectedCount} / {selectableApplications.length} 个可导出应用
        </Text>
      </Space>
      <Table<BatchAppRecord>
        size="small"
        rowKey="application_id"
        loading={loading}
        dataSource={applications}
        pagination={false}
        scroll={{ y: 340 }}
        rowSelection={{
          selectedRowKeys: selectedKeys,
          onChange: (keys) => setSelectedKeys(keys.map(String)),
          getCheckboxProps: (record) => ({
            disabled: record.code === SYSTEM_APPLICATION_CODE,
          }),
        }}
        columns={[
          {
            title: '应用名称',
            dataIndex: 'name',
            render: (_: unknown, record: BatchAppRecord) => (
              <span>
                {record.name || record.code || record.application_id}
                {record.code === SYSTEM_APPLICATION_CODE ? (
                  <Tag color="default" style={{ marginLeft: 8 }}>
                    系统内置，不参与导出
                  </Tag>
                ) : null}
              </span>
            ),
          },
          {
            title: '缩写简称',
            dataIndex: 'code',
            width: 160,
            render: (value?: string) => <Text code>{value || '—'}</Text>,
          },
          {
            title: 'API 状态',
            dataIndex: 'api_enabled',
            width: 110,
            render: (value?: boolean) =>
              value ? <Tag color="green">已启用</Tag> : <Tag>未启用</Tag>,
          },
        ]}
      />
    </Modal>
  );
};

export default BatchPermissionsExportModal;
