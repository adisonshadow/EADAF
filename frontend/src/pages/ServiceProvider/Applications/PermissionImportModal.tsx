import { InboxOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Empty,
  Modal,
  Radio,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
  Upload,
} from 'antd';
import { message, modal } from '@/utils/antdAppApis';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getApiData, isApiSuccess } from '@/utils/apiResponse';
import {
  postApplicationPermissionsImport,
  postApplicationPermissionsImportPreview,
  postApplicationsPermissionsImport,
  postApplicationsPermissionsImportPreview,
  type PermissionImportMode,
  type PermissionImportPreviewRaw,
  type PermissionImportResultRaw,
} from '@/services/EADAF/api/applicationPermissions';
import {
  describeImportMode,
  extractApiError,
  getBatchStatusMeta,
  getDiffActionMeta,
  getScopeTypeLabel,
  isBatchApplicationApplicable,
  isBatchPreviewApplicable,
  normalizeImportPreview,
  readPermissionJsonFile,
  type NormalizedBatchApplication,
  type NormalizedImportError,
  type NormalizedImportItem,
  type NormalizedImportPreview,
  type NormalizedImportSummary,
} from './permissionUtils';
import PermissionImpactNotice, { hasUserAccessImpact } from './PermissionImpactNotice';

export interface PermissionImportTarget {
  mode: 'single' | 'batch';
  applicationId?: string;
  applicationCode?: string;
  applicationName?: string;
}

interface PermissionImportModalProps {
  open: boolean;
  target: PermissionImportTarget;
  onClose: () => void;
  /** 导入成功后回调（刷新权限 / 列表） */
  onImported?: () => void;
  /** 用当前应用权限清单 / 树名称解析 code 的展示名 */
  labelResolver?: (scopeType: string, scopeCode: string) => string | undefined;
}

const { Text } = Typography;

function resolveDisplayName(
  item: { scopeType: string; scopeCode: string; label?: string },
  labelResolver?: (scopeType: string, scopeCode: string) => string | undefined,
): string | undefined {
  if (item.label) return item.label;
  const fromCatalog = labelResolver?.(item.scopeType, item.scopeCode);
  if (fromCatalog && fromCatalog !== item.scopeCode) return fromCatalog;
  return undefined;
}

const ImportItemsTable: React.FC<{
  items: NormalizedImportItem[];
  labelResolver?: (scopeType: string, scopeCode: string) => string | undefined;
}> = ({ items, labelResolver }) => {
  if (!items.length) return null;
  return (
    <Table<NormalizedImportItem>
      size="small"
      rowKey={(record, index) => `${record.scopeType}:${record.scopeCode}:${record.action}:${index}`}
      dataSource={items}
      pagination={false}
      scroll={{ y: 220 }}
      columns={[
        {
          title: '动作',
          dataIndex: 'action',
          width: 90,
          render: (value: string) => {
            const meta = getDiffActionMeta(value);
            return <Tag color={meta.color}>{meta.label}</Tag>;
          },
        },
        {
          title: '范围',
          dataIndex: 'scopeType',
          width: 110,
          render: (value: string) => getScopeTypeLabel(value),
        },
        {
          title: '权限 code / 名称',
          dataIndex: 'scopeCode',
          render: (_: unknown, record: NormalizedImportItem) => {
            const displayName = resolveDisplayName(record, labelResolver);
            return (
              <div>
                <Text code>{record.scopeCode || '—'}</Text>
                {displayName ? (
                  <Text type="secondary" style={{ marginLeft: 8 }}>
                    {displayName}
                  </Text>
                ) : null}
                {record.legacyExempt ? (
                  <Tag color="orange" style={{ marginLeft: 8 }}>
                    历史豁免
                  </Tag>
                ) : null}
              </div>
            );
          },
        },
        {
          title: '说明',
          dataIndex: 'reason',
          render: (value?: string) => value || '—',
        },
      ]}
    />
  );
};

const ErrorList: React.FC<{ errors: NormalizedImportError[]; title?: string }> = ({
  errors,
  title,
}) => {
  if (!errors.length) return null;
  return (
    <Alert
      type="error"
      showIcon
      style={{ marginBottom: 12 }}
      message={title || `错误（${errors.length} 项）`}
      description={
        <div style={{ maxHeight: 180, overflowY: 'auto', fontSize: 12, lineHeight: 1.8 }}>
          {errors.map((error, index) => (
            <div key={`import-error-${index}`}>
              {error.scopeType ? `[${getScopeTypeLabel(error.scopeType)}] ` : ''}
              {error.scopeCode ? `${error.scopeCode}：` : ''}
              {error.message}
            </div>
          ))}
        </div>
      }
    />
  );
};

const SummaryBadges: React.FC<{
  summary?: NormalizedImportSummary;
  items: NormalizedImportItem[];
  applications: NormalizedBatchApplication[];
  isResult: boolean;
  isBatch: boolean;
}> = ({ summary, items, applications, isResult, isBatch }) => {
  if (isBatch) {
    const apps = applications || [];
    const total = summary?.total ?? apps.length;
    const okCount =
      summary?.ok ?? apps.filter((app) => isBatchApplicationApplicable(app)).length;
    const appliedCount =
      summary?.applied ?? apps.filter((app) => app.status === 'applied').length;
    const failedCount =
      summary?.failed ?? apps.filter((app) => app.status === 'failed').length;
    const skippedCount =
      summary?.skipped ??
      apps.filter((app) =>
        ['skipped', 'forbidden', 'invalid', 'not_found', 'system'].includes(app.status),
      ).length;
    return (
      <Space wrap size={[8, 8]} style={{ marginBottom: 12 }}>
        <Tag color="blue">应用总数 {total}</Tag>
        {isResult ? (
          <>
            <Tag color="green">已应用 {appliedCount}</Tag>
            <Tag color={failedCount ? 'red' : 'default'}>失败 {failedCount}</Tag>
            {skippedCount ? <Tag>跳过 {skippedCount}</Tag> : null}
          </>
        ) : (
          <>
            <Tag color="green">可应用 {okCount}</Tag>
            <Tag color={total - okCount > 0 ? 'orange' : 'default'}>
              不可应用 {Math.max(total - okCount, 0)}
            </Tag>
          </>
        )}
        {summary?.mode ? (
          <Tag>{summary.mode === 'replace' ? '替换全部' : '合并'}</Tag>
        ) : null}
      </Space>
    );
  }

  const countAction = (action: string) => items.filter((item) => item.action === action).length;
  const added = summary?.added ?? countAction('add');
  const existing = summary?.existing ?? countAction('exists');
  const removed = summary?.removed ?? countAction('remove');
  const invalid = summary?.invalid ?? countAction('invalid');
  const forbidden = summary?.forbidden ?? countAction('forbidden');
  return (
    <Space wrap size={[8, 8]} style={{ marginBottom: 12 }}>
      <Tag color="green">新增 {added}</Tag>
      <Tag>已存在 {existing}</Tag>
      {removed > 0 || summary?.removed !== undefined ? (
        <Tag color="red">将移除 {removed}</Tag>
      ) : null}
      {invalid > 0 || summary?.invalid !== undefined ? (
        <Tag color="orange">无效 {invalid}</Tag>
      ) : null}
      {forbidden > 0 || summary?.forbidden !== undefined ? (
        <Tag color="volcano">不可申请 {forbidden}</Tag>
      ) : null}
      {summary?.totalIncoming !== undefined ? (
        <Tag color="blue">文件内权限 {summary.totalIncoming}</Tag>
      ) : null}
      {summary?.mode ? <Tag>{summary.mode === 'replace' ? '替换全部' : '合并'}</Tag> : null}
    </Space>
  );
};

const BatchApplicationsTable: React.FC<{
  applications: NormalizedBatchApplication[];
  labelResolver?: (scopeType: string, scopeCode: string) => string | undefined;
}> = ({ applications, labelResolver }) => {
  if (!applications.length) return null;
  return (
    <Table<NormalizedBatchApplication>
      size="small"
      rowKey={(record, index) => `${record.applicationCode}-${index}`}
      dataSource={applications}
      pagination={false}
      scroll={{ y: 300 }}
      columns={[
        {
          title: '应用',
          dataIndex: 'applicationCode',
          width: 180,
          render: (_: unknown, record: NormalizedBatchApplication) => (
            <div>
              <Text strong>{record.applicationCode}</Text>
              {record.applicationId ? (
                <div>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {record.applicationId}
                  </Text>
                </div>
              ) : null}
            </div>
          ),
        },
        {
          title: '状态',
          dataIndex: 'status',
          width: 130,
          render: (_: unknown, record: NormalizedBatchApplication) => {
            const meta = getBatchStatusMeta(record.status);
            return <Tag color={meta.color}>{meta.label}</Tag>;
          },
        },
        {
          title: '权限变化',
          key: 'summary',
          render: (_: unknown, record: NormalizedBatchApplication) => {
            const s = record.summary;
            if (!s) return '—';
            return (
              <Space wrap size={[4, 4]}>
                {s.added !== undefined ? <Tag color="green">新增 {s.added}</Tag> : null}
                {s.existing !== undefined ? <Tag>已存在 {s.existing}</Tag> : null}
                {s.removed !== undefined ? <Tag color="red">移除 {s.removed}</Tag> : null}
                {s.invalid !== undefined ? <Tag color="orange">无效 {s.invalid}</Tag> : null}
                {s.forbidden !== undefined ? (
                  <Tag color="volcano">不可申请 {s.forbidden}</Tag>
                ) : null}
                {!s.added &&
                !s.existing &&
                !s.removed &&
                !s.invalid &&
                !s.forbidden ? (
                  <Tag>无变化</Tag>
                ) : null}
              </Space>
            );
          },
        },
        {
          title: '错误',
          key: 'errors',
          width: 80,
          render: (_: unknown, record: NormalizedBatchApplication) => {
            const count = record.errors.length + (record.message ? 1 : 0);
            return count ? <Tag color="red">{count}</Tag> : '—';
          },
        },
      ]}
      expandable={{
        rowExpandable: (record) =>
          record.items.length > 0 || record.errors.length > 0 || !!record.message,
        expandedRowRender: (record) => (
          <div style={{ padding: '4px 0' }}>
            {record.message ? (
              <Alert type="warning" showIcon message={record.message} style={{ marginBottom: 8 }} />
            ) : null}
            <ErrorList errors={record.errors} />
            {hasUserAccessImpact(record.userAccessImpact) ? (
              <PermissionImpactNotice
                impact={record.userAccessImpact}
                title="该应用的用户访问影响（随应用组织范围来源）"
              />
            ) : null}
            <ImportItemsTable items={record.items} labelResolver={labelResolver} />
          </div>
        ),
      }}
    />
  );
};

const PermissionImportModal: React.FC<PermissionImportModalProps> = ({
  open,
  target,
  onClose,
  onImported,
  labelResolver,
}) => {
  const [file, setFile] = useState<File | null>(null);
  const [parsedFile, setParsedFile] = useState<Record<string, unknown> | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [mode, setMode] = useState<PermissionImportMode>('merge');
  const [preview, setPreview] = useState<NormalizedImportPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState<NormalizedImportPreview | null>(null);
  const [resultError, setResultError] = useState<string | null>(null);
  const previewSeq = useRef(0);

  const isBatch = target.mode === 'batch';
  const importAttempted = !!(result || resultError);

  const resetState = useCallback(() => {
    previewSeq.current += 1;
    setFile(null);
    setParsedFile(null);
    setFileError(null);
    setMode('merge');
    setPreview(null);
    setPreviewLoading(false);
    setPreviewError(null);
    setApplying(false);
    setResult(null);
    setResultError(null);
  }, []);

  useEffect(() => {
    if (!open) return;
    resetState();
  }, [open, target.mode, target.applicationId, resetState]);

  const runPreview = useCallback(
    async (parsed: Record<string, unknown>, nextMode: PermissionImportMode) => {
      const seq = ++previewSeq.current;
      setPreviewLoading(true);
      setPreviewError(null);
      setPreview(null);
      setResult(null);
      setResultError(null);
      try {
        const response =
          target.mode === 'single' && target.applicationId
            ? await postApplicationPermissionsImportPreview(
                target.applicationId,
                parsed,
                nextMode,
              )
            : await postApplicationsPermissionsImportPreview(parsed, nextMode);
        if (seq !== previewSeq.current) return;
        if (isApiSuccess(response)) {
          const data = getApiData<PermissionImportPreviewRaw>(response);
          setPreview(normalizeImportPreview(data));
        } else {
          const responseMessage =
            (response as { message?: string }).message || '导入预览失败';
          const data = getApiData<PermissionImportPreviewRaw>(response);
          if (data) setPreview(normalizeImportPreview(data));
          setPreviewError(responseMessage);
        }
      } catch (error) {
        if (seq !== previewSeq.current) return;
        const { message: errorMessage, data } = extractApiError(error, '导入预览失败');
        if (data) setPreview(normalizeImportPreview(data));
        setPreviewError(errorMessage);
      } finally {
        if (seq === previewSeq.current) setPreviewLoading(false);
      }
    },
    [target.mode, target.applicationId],
  );

  const handleFile = useCallback(
    async (rawFile: File) => {
      // 使上一个文件仍在途的预览失效，避免旧结果回填到新文件
      previewSeq.current += 1;
      setPreviewLoading(false);
      setFile(rawFile);
      setFileError(null);
      setParsedFile(null);
      setPreview(null);
      setPreviewError(null);
      setResult(null);
      setResultError(null);
      try {
        const parsed = await readPermissionJsonFile(rawFile);
        setParsedFile(parsed);
        await runPreview(parsed, mode);
      } catch (error) {
        setFileError(error instanceof Error ? error.message : '读取文件失败，请重新选择文件');
      }
    },
    [mode, runPreview],
  );

  const handleModeChange = (nextMode: PermissionImportMode) => {
    setMode(nextMode);
    if (parsedFile && !applying && !importAttempted) {
      void runPreview(parsedFile, nextMode);
    }
  };

  const performApply = async () => {
    if (!parsedFile || !preview || applying) return;
    if (target.mode === 'single' && !target.applicationId) {
      message.error('缺少应用 ID，无法导入');
      return;
    }
    setApplying(true);
    setResult(null);
    setResultError(null);
    try {
      const response =
        target.mode === 'single' && target.applicationId
          ? await postApplicationPermissionsImport(
              target.applicationId,
              parsedFile,
              mode,
            )
          : await postApplicationsPermissionsImport(parsedFile, mode);
      if (isApiSuccess(response)) {
        const data = getApiData<PermissionImportResultRaw>(response);
        const normalized = normalizeImportPreview(data);
        setResult(normalized);
        onImported?.();
        if (target.mode === 'single') {
          if (normalized.errors.length > 0) {
            message.warning('导入已执行，但存在错误或未生效项，请查看结果明细');
          } else {
            message.success('应用权限导入成功');
          }
        } else {
          const failedCount =
            normalized.failed ??
            normalized.applications.filter((app) => app.status === 'failed').length;
          if (failedCount > 0) {
            message.warning(`批量导入完成：失败 ${failedCount} 个应用，请查看逐应用结果`);
          } else {
            message.success('批量导入完成');
          }
        }
      } else {
        const responseMessage = (response as { message?: string }).message || '导入失败';
        const data = getApiData<PermissionImportResultRaw>(response);
        setResultError(responseMessage);
        if (data) setResult(normalizeImportPreview(data));
        message.error(responseMessage);
      }
    } catch (error) {
      const { message: errorMessage, data } = extractApiError(error, '导入失败');
      setResultError(errorMessage);
      if (data) setResult(normalizeImportPreview(data));
      message.error(errorMessage);
    } finally {
      setApplying(false);
    }
  };

  const handleApply = async () => {
    if (!parsedFile || !preview || applying) return;
    if (target.mode === 'single' && !target.applicationId) {
      message.error('缺少应用 ID，无法导入');
      return;
    }
    if (mode === 'replace') {
      // 替换全部会移除文件中未包含的现有权限：预览后再做一次显式确认
      const removedCount = isBatch
        ? preview.applications.reduce(
            (sum, app) =>
              sum +
              (app.summary?.removed ??
                app.items.filter((item) => item.action === 'remove').length),
            0,
          )
        : preview.summary?.removed ??
          preview.items.filter((item) => item.action === 'remove').length;
      const targetText = isBatch
        ? `批量文件内 ${preview.applications.length} 个应用`
        : `应用 ${target.applicationCode || target.applicationId || ''}`;
      modal.confirm({
        title: '确认替换全部权限？',
        content:
          removedCount > 0
            ? `${targetText}：将移除 ${removedCount} 项未出现在文件中的现有权限；替换后不可自动恢复。是否继续导入？`
            : `${targetText}：替换全部模式会以文件为准覆盖现有权限（本次未检测到将被移除的项）。是否继续导入？`,
        okText: '确认替换并导入',
        cancelText: '再检查一下',
        okButtonProps: { danger: true },
        centered: true,
        onOk: async () => {
          await performApply();
        },
      });
      return;
    }
    await performApply();
  };

  const handleClose = () => {
    if (applying) return;
    resetState();
    onClose();
  };

  const dataToRender = result || preview;
  const singleApplicable =
    !!preview &&
    !previewError &&
    preview.canApply &&
    preview.summary?.canApply !== false;
  const batchApplicable = !!preview && !previewError && isBatchPreviewApplicable(preview);
  const applicable =
    !!parsedFile && !previewLoading && (isBatch ? batchApplicable : singleApplicable);
  const applicableAppCount = preview
    ? preview.applications.filter(isBatchApplicationApplicable).length
    : 0;
  const canApply = applicable && !applying && !importAttempted;

  const resultSummaryAlert = (() => {
    if (!result) return null;
    // HTTP 400/403 且带 data 的失败：不展示“导入已执行/已应用”，只展示错误与校验明细
    if (resultError) return null;
    if (isBatch) {
      const failedCount =
        result.failed ?? result.applications.filter((app) => app.status === 'failed').length;
      const appliedCount =
        typeof result.applied === 'number'
          ? result.applied
          : result.applications.filter((app) => app.status === 'applied').length;
      if (failedCount > 0) {
        return (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message={`导入完成：成功 ${appliedCount} 个应用，失败 ${failedCount} 个应用`}
            description="逐应用独立事务；失败应用不影响其它应用已应用的权限，请在下方逐应用结果中查看原因。"
          />
        );
      }
      return (
        <Alert
          type="success"
          showIcon
          style={{ marginBottom: 12 }}
          message={`批量导入完成：已应用 ${appliedCount} 个应用`}
        />
      );
    }
    if (result.errors.length > 0) {
      return (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message="导入已执行，但存在错误或未生效项"
          description="请查看下方差异与错误明细；如后端整单回滚，可修正文件后重试。"
        />
      );
    }
    return (
      <Alert
        type="success"
        showIcon
        style={{ marginBottom: 12 }}
        message="应用权限导入完成"
        description="已按预览结果写入应用权限；下方为本次导入结果明细。"
      />
    );
  })();

  const footer = importAttempted
    ? [
        <Button key="done" type="primary" onClick={handleClose}>
          完成
        </Button>,
      ]
    : [
        <Button key="cancel" onClick={handleClose} disabled={applying}>
          取消
        </Button>,
        <Button
          key="apply"
          type="primary"
          loading={applying}
          disabled={!canApply}
          onClick={() => void handleApply()}
        >
          {isBatch && applicableAppCount > 0
            ? `应用导入（${applicableAppCount} 个应用）`
            : '应用导入'}
        </Button>,
      ];

  const handleDownloadTemplateHint = () => {
    message.info(
      isBatch
        ? '请先用应用列表「批量导出权限」导出批量 JSON，再基于导出文件修改后导入。'
        : '请先用「应用权限」弹窗右上角「导出」导出当前应用权限 JSON，再基于导出文件修改后导入。',
    );
  };

  return (
    <Modal
      open={open}
      title={isBatch ? '批量导入应用权限' : '导入应用权限'}
      width={920}
      onCancel={handleClose}
      footer={footer}
      maskClosable={false}
      destroyOnHidden
      centered
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12 }}
        message={
          isBatch
            ? '批量导入只包含应用身份权限（业务数据 API / 平台接口 / 事件推送 code），按 application.code 映射；不存在的应用不会自动创建，EADAF 不参与。'
            : `导入目标应用：${target.applicationCode || target.applicationId || '—'}${target.applicationName ? `（${target.applicationName}）` : ''}。文件只包含应用身份权限，不包含用户权限、组织范围、SSO、密钥、数据范围与启用状态。`
        }
        action={
          <Button type="link" size="small" onClick={handleDownloadTemplateHint}>
            文件从哪来？
          </Button>
        }
      />

      <div style={{ marginBottom: 12 }}>
        <Upload.Dragger
          accept=".json,application/json"
          maxCount={1}
          showUploadList={false}
          disabled={applying}
          beforeUpload={(uploadFile) => {
            void handleFile(uploadFile as unknown as File);
            return false;
          }}
        >
          <p className="ant-upload-drag-icon">
            <InboxOutlined />
          </p>
          <p className="ant-upload-text">点击或拖拽权限 JSON 文件到此处</p>
          <p className="ant-upload-hint">
            {isBatch
              ? '批量文件 kind：eadaf.application-permissions.batch；仅在后端校验与解析，前端不写入任何数据'
              : '单应用文件 kind：eadaf.application-permissions；仅在后端校验与解析，前端不写入任何数据'}
          </p>
        </Upload.Dragger>
        {file ? (
          <div style={{ marginTop: 8, fontSize: 12 }}>
            <Text type="secondary">
              已选择：{file.name}（{Math.max(file.size / 1024, 0.1).toFixed(1)} KB）
            </Text>
            {fileError ? null : (
              <Text type="secondary" style={{ marginLeft: 8 }}>
                选择其它文件可直接替换
              </Text>
            )}
          </div>
        ) : null}
      </div>

      {fileError ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message="文件解析失败"
          description={fileError}
        />
      ) : null}

      <div style={{ marginBottom: 12 }}>
        <Text strong style={{ marginRight: 12 }}>
          导入方式
        </Text>
        <Radio.Group
          value={mode}
          onChange={(event) => handleModeChange(event.target.value as PermissionImportMode)}
          disabled={applying || importAttempted}
        >
          <Radio value="merge">合并（默认，仅追加，不删除已有权限）</Radio>
          <Radio value="replace">替换全部（移除文件中未包含的现有权限）</Radio>
        </Radio.Group>
        <div style={{ marginTop: 4, fontSize: 12 }}>
          <Text type={mode === 'replace' ? 'danger' : 'secondary'}>
            {describeImportMode(mode)}
            {mode === 'replace'
              ? '：请务必确认预览中的「将移除」清单与二次确认，避免误删现有权限。'
              : '：与飞书「导入的权限作为新增申请」语义一致，不会移除已有权限。'}
          </Text>
        </div>
      </div>

      {previewError ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message="导入预览未通过"
          description={previewError}
        />
      ) : null}
      {resultError ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message="导入失败"
          description={resultError}
        />
      ) : null}

      {previewLoading ? (
        <div style={{ padding: '32px 0', textAlign: 'center' }}>
          <Spin tip="正在校验文件并生成差异预览…">
            <div style={{ minHeight: 48 }} />
          </Spin>
        </div>
      ) : null}

      {dataToRender ? (
        <Spin spinning={previewLoading}>
          <div>
            {resultSummaryAlert}
            {!result && previewError ? (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 12 }}
                message="校验未通过，当前无法应用导入"
                description="请先根据下方错误/无效项修正文件或权限，再重新选择文件预览。"
              />
            ) : null}
            {!result &&
            !previewError &&
            preview?.summary?.canApply === false ? (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 12 }}
                message="当前不可应用导入"
                description="后端校验结果为不可应用（可能缺少能力、存在无效项或超出授权上限），请查看下方错误与明细。"
              />
            ) : null}
            <SummaryBadges
              summary={dataToRender.summary}
              items={dataToRender.items}
              applications={dataToRender.applications}
              isResult={!!result && !resultError}
              isBatch={isBatch}
            />
            <ErrorList errors={dataToRender.errors} />
            {hasUserAccessImpact(dataToRender.impact) ? (
              <PermissionImpactNotice impact={dataToRender.impact} />
            ) : null}
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 12 }}
              message="目标环境复核提示"
              description="组织范围不随权限文件导入；目标环境的组织绑定可能不同，带「随应用组织范围」来源的业务 API 实际命中人群请在目标环境复核。"
            />
            {isBatch ? (
              dataToRender.applications.length ? (
                <BatchApplicationsTable
                  applications={dataToRender.applications}
                  labelResolver={labelResolver}
                />
              ) : (
                <Empty description="未识别到任何应用条目" />
              )
            ) : dataToRender.items.length ? (
              <ImportItemsTable items={dataToRender.items} labelResolver={labelResolver} />
            ) : (
              <Empty description="没有可应用的权限变更" />
            )}
          </div>
        </Spin>
      ) : null}

      {!previewLoading && !dataToRender && !fileError && !parsedFile ? (
        <Empty description="请选择要导入的权限 JSON 文件，选择后会自动校验并展示差异" />
      ) : null}
    </Modal>
  );
};

export default PermissionImportModal;
