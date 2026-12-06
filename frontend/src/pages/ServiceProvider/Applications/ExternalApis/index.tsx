import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Drawer,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  deleteApplicationExternalApi,
  getApplicationExternalApis,
  postApplicationExternalApi,
  putApplicationExternalApi,
} from '@/services/EADAF/api/applicationExternalApis';
import { getApiData, getApiErrorMessage, isApiSuccess } from '@/utils/apiResponse';
import { message } from '@/utils/antdAppApis';

const { Text, Paragraph } = Typography;

const METHODS: API.ApplicationExternalApiMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

const METHOD_COLOR: Record<API.ApplicationExternalApiMethod, string> = {
  GET: 'green',
  POST: 'blue',
  PUT: 'orange',
  PATCH: 'purple',
  DELETE: 'red',
};

const AUTH_LABEL: Record<API.ApplicationExternalApiAuthType, string> = {
  integration_key: '集成密钥',
  bearer: 'Bearer',
  none: '公开',
};

const AUTH_OPTIONS = [
  { label: '集成密钥（第三方持 eadaf_pk_ 调用）', value: 'integration_key' },
  { label: 'Bearer（对方平台的 Token）', value: 'bearer' },
  { label: '公开（无需鉴权）', value: 'none' },
];

/** 表单里 JSON 字段按文本编辑，提交前解析；后端也接受 JSON 字符串 */
interface ExternalApiFormValues {
  method: API.ApplicationExternalApiMethod;
  path: string;
  baseUrl: string;
  summary: string;
  description?: string;
  authType: API.ApplicationExternalApiAuthType;
  authNote?: string;
  tags?: string[];
  requestSchemaText?: string;
  responseSchemaText?: string;
  requestExampleText?: string;
  responseExampleText?: string;
  enabled: boolean;
  sortOrder?: number;
}

function toJsonText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '';
  }
}

function parseJsonText(text?: string): unknown {
  const trimmed = String(text || '').trim();
  if (!trimmed) return undefined;
  return JSON.parse(trimmed);
}

/** 路径校验：以 / 开头，{name} 或 :name，不含空格 / ? / #，大括号配对 */
function validatePathRule(_: unknown, value?: string) {
  const path = String(value || '').trim();
  if (!path) return Promise.reject(new Error('请输入接口路径'));
  if (!path.startsWith('/')) return Promise.reject(new Error('路径须以 / 开头'));
  if (/[\s?#]/.test(path)) return Promise.reject(new Error('路径不能包含空格、? 或 #'));
  const braces = (path.match(/\{/g) || []).length - (path.match(/\}/g) || []).length;
  if (braces !== 0) return Promise.reject(new Error('大括号不配对'));
  return Promise.resolve();
}

function validateBaseUrlRule(_: unknown, value?: string) {
  const url = String(value || '').trim();
  if (!url) return Promise.reject(new Error('请输入服务地址'));
  if (!/^https?:\/\/.+/i.test(url)) return Promise.reject(new Error('服务地址须以 http:// 或 https:// 开头'));
  if (/\s/.test(url)) return Promise.reject(new Error('服务地址不能包含空格'));
  return Promise.resolve();
}

function validateJsonRule(_: unknown, value?: string) {
  try {
    parseJsonText(value);
    return Promise.resolve();
  } catch {
    return Promise.reject(new Error('不是合法 JSON'));
  }
}

interface ExternalApisTabProps {
  applicationId: string;
}

/**
 * 应用详情 →「外部接口」Tab。
 *
 * 外部接口 = 应用自建/托管的接口（BFF、独立服务），登记后进入公开 API 文档，
 * 由平台统一给出 method/path/鉴权说明，避免契约散落在 Wiki。
 */
const ExternalApisTab: React.FC<ExternalApisTabProps> = ({ applicationId }) => {
  const [form] = Form.useForm<ExternalApiFormValues>();
  const [items, setItems] = useState<API.ApplicationExternalApiItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<API.ApplicationExternalApiItem | null>(null);
  const [saving, setSaving] = useState(false);
  const baseUrl = Form.useWatch('baseUrl', form);

  const load = useCallback(async () => {
    if (!applicationId) return;
    setLoading(true);
    try {
      const res = await getApplicationExternalApis(applicationId, { skipErrorHandler: true });
      if (isApiSuccess(res)) {
        setItems(getApiData<{ items?: API.ApplicationExternalApiItem[] }>(res)?.items || []);
      } else {
        message.error(getApiErrorMessage(res, '加载外部接口失败'));
      }
    } catch (error) {
      message.error(getApiErrorMessage(error, '加载外部接口失败'));
    } finally {
      setLoading(false);
    }
  }, [applicationId]);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({
      method: 'POST',
      authType: 'integration_key',
      enabled: true,
      sortOrder: 0,
      tags: [],
    });
    setDrawerOpen(true);
  };

  const openEdit = (record: API.ApplicationExternalApiItem) => {
    setEditing(record);
    form.resetFields();
    form.setFieldsValue({
      method: record.method,
      path: record.path,
      baseUrl: record.baseUrl,
      summary: record.summary,
      description: record.description || '',
      authType: record.authType || 'none',
      authNote: record.authNote || '',
      tags: record.tags || [],
      requestSchemaText: toJsonText(record.requestSchema),
      responseSchemaText: toJsonText(record.responseSchema),
      requestExampleText: toJsonText(record.requestExample),
      responseExampleText: toJsonText(record.responseExample),
      enabled: record.status !== 'disabled',
      sortOrder: record.sortOrder ?? 0,
    });
    setDrawerOpen(true);
  };

  const handleSubmit = async () => {
    let values: ExternalApiFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }

    const payload: API.ApplicationExternalApiInput = {
      method: values.method,
      path: values.path.trim(),
      baseUrl: values.baseUrl.trim(),
      summary: values.summary.trim(),
      description: values.description?.trim() || undefined,
      authType: values.authType,
      authNote: values.authNote?.trim() || undefined,
      tags: values.tags || [],
      requestSchema: parseJsonText(values.requestSchemaText),
      responseSchema: parseJsonText(values.responseSchemaText),
      requestExample: parseJsonText(values.requestExampleText),
      responseExample: parseJsonText(values.responseExampleText),
      status: values.enabled ? 'enabled' : 'disabled',
      sortOrder: values.sortOrder ?? 0,
    };

    setSaving(true);
    try {
      const res = editing
        ? await putApplicationExternalApi(applicationId, editing.id, payload, { skipErrorHandler: true })
        : await postApplicationExternalApi(applicationId, payload, { skipErrorHandler: true });
      if (isApiSuccess(res)) {
        message.success(editing ? '外部接口已更新' : '外部接口已登记');
        setDrawerOpen(false);
        await load();
      } else {
        message.error(getApiErrorMessage(res, '保存失败'));
      }
    } catch (error) {
      // 409（同 method + path 重复）、400（JSON/路径非法）都带后端可读 message
      message.error(getApiErrorMessage(error, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (record: API.ApplicationExternalApiItem) => {
    try {
      const res = await deleteApplicationExternalApi(applicationId, record.id, { skipErrorHandler: true });
      if (isApiSuccess(res)) {
        message.success('已删除');
        await load();
      } else {
        message.error(getApiErrorMessage(res, '删除失败'));
      }
    } catch (error) {
      message.error(getApiErrorMessage(error, '删除失败'));
    }
  };

  const columns = useMemo<ColumnsType<API.ApplicationExternalApiItem>>(
    () => [
      {
        title: '方法',
        dataIndex: 'method',
        width: 90,
        render: (value: API.ApplicationExternalApiMethod) => (
          <Tag color={METHOD_COLOR[value] || 'default'}>{value}</Tag>
        ),
      },
      {
        title: '路径',
        dataIndex: 'path',
        width: 280,
        render: (value: string) => <Text code>{value}</Text>,
      },
      {
        title: '摘要',
        dataIndex: 'summary',
        ellipsis: true,
        render: (value?: string) => value || '-',
      },
      {
        title: '服务地址',
        dataIndex: 'baseUrl',
        width: 240,
        ellipsis: true,
        render: (value?: string) => (value ? <Text type="secondary">{value}</Text> : '-'),
      },
      {
        title: '鉴权',
        dataIndex: 'authType',
        width: 110,
        render: (value: API.ApplicationExternalApiAuthType) => <Tag>{AUTH_LABEL[value] || value}</Tag>,
      },
      {
        title: '状态',
        dataIndex: 'status',
        width: 90,
        render: (value: string) => (value === 'disabled'
          ? <Tag>已停用</Tag>
          : <Tag color="success">启用</Tag>),
      },
      {
        title: '操作',
        key: 'actions',
        width: 140,
        fixed: 'right',
        render: (_, record) => (
          <Space size="small">
            <Button type="link" size="small" onClick={() => openEdit(record)}>编辑</Button>
            <Popconfirm
              title="删除后将从 API 文档中移除，确定删除？"
              okText="删除"
              okButtonProps={{ danger: true }}
              cancelText="取消"
              onConfirm={() => void handleDelete(record)}
            >
              <Button type="link" size="small" danger>删除</Button>
            </Popconfirm>
          </Space>
        ),
      },
    ],
    // openEdit/handleDelete 依赖 applicationId 与 items，随渲染重建即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [applicationId, items],
  );

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        message="外部接口 = 本应用自建/托管的接口"
        description="登记后会出现在应用的公开 API 文档里（含 method、path、鉴权说明与报文示例）。平台内的 Data API 由服务自动收录，无需在这里重复登记。"
      />

      <Space>
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
          登记外部接口
        </Button>
        <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
          刷新
        </Button>
      </Space>

      <Table
        rowKey={(record) => record.id}
        size="middle"
        loading={loading}
        columns={columns}
        dataSource={items}
        pagination={false}
        scroll={{ x: 1100 }}
        locale={{
          emptyText: '该应用还没有登记外部接口。点击「登记外部接口」添加，例如回调地址或订单查询接口。',
        }}
      />

      <Drawer
        title={editing ? '编辑外部接口' : '登记外部接口'}
        width={720}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        destroyOnHidden
        extra={(
          <Space>
            <Button onClick={() => setDrawerOpen(false)}>取消</Button>
            <Button type="primary" loading={saving} onClick={() => void handleSubmit()}>
              保存
            </Button>
          </Space>
        )}
      >
        <Form form={form} layout="vertical">
          <Space orientation="vertical" size={0} style={{ width: '100%' }}>
            <Space size={16} style={{ width: '100%' }} align="start">
              <Form.Item
                name="method"
                label="方法"
                rules={[{ required: true, message: '请选择方法' }]}
                style={{ width: 160 }}
              >
                <Select options={METHODS.map((method) => ({ label: method, value: method }))} />
              </Form.Item>
              <Form.Item
                name="path"
                label="路径"
                style={{ flex: 1, minWidth: 320 }}
                rules={[{ validator: validatePathRule }]}
                extra="示例：/api/naili/integrations/production/orders/{orderNo}；也支持 :orderNo 写法"
              >
                <Input placeholder="/api/naili/xxx/{id}" allowClear />
              </Form.Item>
            </Space>

            <Form.Item
              name="baseUrl"
              label="服务地址"
              rules={[{ validator: validateBaseUrlRule }]}
              extra="该接口实际部署的地址（例如 https://naili-api.jiayuanzhizao.com）"
            >
              <Input placeholder="https://api.example.com" allowClear />
            </Form.Item>
            {String(baseUrl || '').startsWith('http://') ? (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 16 }}
                message="该地址不是 HTTPS，调用方凭据可能以明文传输"
                description="仅提示，不影响保存。生产环境建议改用 HTTPS。"
              />
            ) : null}

            <Form.Item
              name="summary"
              label="摘要"
              rules={[
                { required: true, message: '请输入摘要' },
                { max: 200, message: '摘要不能超过 200 个字符' },
              ]}
            >
              <Input placeholder="一句话说明这个接口做什么" maxLength={200} showCount allowClear />
            </Form.Item>

            <Form.Item name="description" label="描述">
              <Input.TextArea placeholder="可选：调用时机、注意事项、错误码约定等" autoSize={{ minRows: 2, maxRows: 5 }} />
            </Form.Item>

            <Space size={16} style={{ width: '100%' }} align="start">
              <Form.Item
                name="authType"
                label="鉴权类型"
                rules={[{ required: true, message: '请选择鉴权类型' }]}
                style={{ width: 340 }}
              >
                <Select options={AUTH_OPTIONS} />
              </Form.Item>
              <Form.Item
                name="authNote"
                label="鉴权说明"
                style={{ flex: 1, minWidth: 280 }}
                rules={[{ max: 500, message: '鉴权说明不能超过 500 个字符' }]}
              >
                <Input placeholder="可选：例如「Header 传 X-API-Key」" maxLength={500} allowClear />
              </Form.Item>
            </Space>

            <Form.Item name="tags" label="标签">
              <Select mode="tags" placeholder="回车添加标签，例如 生产 / 物流 / 回调" tokenSeparators={[',']} />
            </Form.Item>

            <Form.Item
              name="requestSchemaText"
              label="请求结构（JSON）"
              rules={[{ validator: validateJsonRule }]}
            >
              <Input.TextArea
                placeholder={'{\n  "orderNo": "string"\n}'}
                autoSize={{ minRows: 3, maxRows: 10 }}
                spellCheck={false}
              />
            </Form.Item>
            <Form.Item
              name="responseSchemaText"
              label="响应结构（JSON）"
              rules={[{ validator: validateJsonRule }]}
            >
              <Input.TextArea
                placeholder={'{\n  "code": 200,\n  "data": {}\n}'}
                autoSize={{ minRows: 3, maxRows: 10 }}
                spellCheck={false}
              />
            </Form.Item>
            <Form.Item
              name="requestExampleText"
              label="请求示例"
              rules={[{ validator: validateJsonRule }]}
            >
              <Input.TextArea autoSize={{ minRows: 2, maxRows: 8 }} spellCheck={false} />
            </Form.Item>
            <Form.Item
              name="responseExampleText"
              label="响应示例"
              rules={[{ validator: validateJsonRule }]}
            >
              <Input.TextArea autoSize={{ minRows: 2, maxRows: 8 }} spellCheck={false} />
            </Form.Item>

            <Space size={16} align="start">
              <Form.Item name="enabled" label="启用" valuePropName="checked">
                <Switch checkedChildren="启用" unCheckedChildren="停用" />
              </Form.Item>
              <Form.Item name="sortOrder" label="排序">
                <InputNumber min={0} max={9999} style={{ width: 120 }} />
              </Form.Item>
            </Space>
          </Space>
        </Form>
      </Drawer>
    </Space>
  );
};

export default ExternalApisTab;
