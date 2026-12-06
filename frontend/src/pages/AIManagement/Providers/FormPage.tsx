import { EditOutlined } from '@ant-design/icons';
import {
  PageContainer,
  ProForm,
  ProFormSelect,
  ProFormSwitch,
  ProFormText,
} from '@ant-design/pro-components';
import { Button, Form, Space, Spin } from 'antd';
import {
  clearBrowserProviderApiKey,
  readBrowserProviderApiKey,
  writeBrowserProviderApiKey,
} from '@eadaf/ai-base';
import { message } from '@/utils/antdAppApis';
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import PageContainerTitleWithBack from '@/components/PageContainerTitleWithBack';
import { useAIFormSurface } from '@/ai/useAIFormSurface';
import {
  getAdminProvidersId,
  patchAdminProvidersId,
  postAdminProviders,
} from '@/services/EADAF/api/adminProviders';
import { getApiData, isApiSuccess } from '@/utils/apiResponse';
import { isMaskedSecret, maskSecret } from '@/utils/secretMask';
import { ADAPTER_TYPE_OPTIONS, SLUG_PATTERN } from '../constants';
import { useInitialState } from '@/providers/InitialStateProvider';

export type ProviderPageMode = 'create' | 'view' | 'edit';

const PAGE_TITLE: Record<ProviderPageMode, string> = {
  create: '新建模型服务商',
  view: '模型服务商详情',
  edit: '编辑模型服务商',
};

interface ProviderFormPageProps {
  mode: ProviderPageMode;
}

const ProviderFormPage: React.FC<ProviderFormPageProps> = ({ mode }) => {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(mode !== 'create');
  const [saving, setSaving] = useState(false);
  const [storedInBrowser, setStoredInBrowser] = useState(false);
  const [apiKeyConfigured, setApiKeyConfigured] = useState(false);
  /** 表单里预填的掩码；提交时值仍是它（或任意掩码）就不改密钥 */
  const [maskedApiKey, setMaskedApiKey] = useState<string | undefined>();
  const { initialState } = useInitialState();
  const allowBrowserApiKey = Boolean(initialState?.systemFeatures?.allowBrowserApiKey);
  const apiKeyBrowserOnly = Form.useWatch('apiKeyBrowserOnly', form);
  const showBrowserOption = allowBrowserApiKey || storedInBrowser || Boolean(apiKeyBrowserOnly);

  const readOnly = mode === 'view';
  const listPath = '/ai_management/providers';

  const loadDetail = useCallback(async () => {
    if (mode === 'create' || !id) return;

    setLoading(true);
    try {
      const response = await getAdminProvidersId({ id });
      if (!isApiSuccess(response)) {
        message.error('获取服务商详情失败');
        navigate(listPath, { replace: true });
        return;
      }
      const data = getApiData<API.AdminProvider>(response);
      if (!data) {
        message.error('获取服务商详情失败');
        navigate(listPath, { replace: true });
        return;
      }
      const browserOnly = data.apiKeyStorage === 'browser';
      const browserApiKey = browserOnly ? readBrowserProviderApiKey(data.id) : undefined;
      // 数据库里的密钥只回显掩码；浏览器模式的密钥可读，也统一按掩码展示，
      // 避免再次打开就明文摊在页面上。提交时掩码原样带回表示不修改。
      const nextMaskedApiKey = data.apiKeyMasked || maskSecret(browserApiKey);
      setStoredInBrowser(browserOnly);
      setApiKeyConfigured(browserOnly ? Boolean(browserApiKey) : Boolean(data.apiKeySet));
      setMaskedApiKey(nextMaskedApiKey);
      form.setFieldsValue({
        ...data,
        apiKey: nextMaskedApiKey,
        apiKeyBrowserOnly: browserOnly,
      });
    } catch {
      message.error('获取服务商详情失败');
      navigate(listPath, { replace: true });
    } finally {
      setLoading(false);
    }
  }, [form, id, listPath, mode, navigate]);

  useAIFormSurface({
    resourceType: 'provider',
    resourceId: mode !== 'create' ? id : undefined,
    form,
    reloadDetail: loadDetail,
  });

  useEffect(() => {
    if (mode === 'create') {
      form.resetFields();
      form.setFieldsValue({ adapterType: 'openai_compatible', isActive: true, apiKeyBrowserOnly: false });
      setStoredInBrowser(false);
      setApiKeyConfigured(false);
      setMaskedApiKey(undefined);
      setLoading(false);
      return;
    }

    if (!id) {
      navigate(listPath, { replace: true });
      return;
    }

    void loadDetail();
  }, [form, id, listPath, loadDetail, mode, navigate]);

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields();
      setSaving(true);
      const browserOnly = Boolean(values.apiKeyBrowserOnly);
      const rawApiKey = typeof values.apiKey === 'string' ? values.apiKey.trim() : '';
      // 预填的掩码原样提交（或用户手打的任意掩码）都视为「不修改」
      const apiKeyChanged = Boolean(rawApiKey)
        && rawApiKey !== maskedApiKey
        && !isMaskedSecret(rawApiKey);

      if (mode === 'create') {
        const response = await postAdminProviders({
          name: values.name,
          slug: values.slug?.trim() || undefined,
          baseUrl: values.baseUrl,
          apiKey: browserOnly ? undefined : (rawApiKey || undefined),
          apiKeyStorage: browserOnly ? 'browser' : 'database',
          adapterType: values.adapterType,
        });
        if (!isApiSuccess(response)) {
          message.error(response.message || '创建失败');
          return;
        }
        const created = getApiData<API.AdminProvider>(response);
        if (browserOnly && created?.id && rawApiKey) {
          writeBrowserProviderApiKey(created.id, rawApiKey);
        }
        message.success(browserOnly ? '创建成功，API Key 只保存在本浏览器' : '创建成功');
      } else if (id) {
        const payload: Record<string, unknown> = {
          name: values.name,
          slug: values.slug,
          baseUrl: values.baseUrl,
          adapterType: values.adapterType,
          isActive: values.isActive,
          apiKeyStorage: browserOnly ? 'browser' : 'database',
        };
        if (!browserOnly && apiKeyChanged) {
          payload.apiKey = rawApiKey;
        }
        const response = await patchAdminProvidersId({ id }, payload);
        if (!isApiSuccess(response)) {
          message.error(response.message || '更新失败');
          return;
        }
        if (browserOnly) {
          if (apiKeyChanged) writeBrowserProviderApiKey(id, rawApiKey);
        } else {
          clearBrowserProviderApiKey(id);
        }
        message.success(browserOnly ? '已更新，API Key 只保存在本浏览器' : '更新成功');
      }
      navigate(listPath);
    } catch (error: unknown) {
      if (!(error as { errorFields?: unknown })?.errorFields) {
        message.error('保存失败');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageContainer
      title={<PageContainerTitleWithBack title={PAGE_TITLE[mode]} />}
      extra={
        readOnly ? (
          <Button
            type="primary"
            icon={<EditOutlined />}
            onClick={() => navigate(`/ai_management/providers/${id}/edit`)}
          >
            编辑
          </Button>
        ) : (
          <Space>
            <Button type="primary" loading={saving} onClick={handleSubmit}>
              保存
            </Button>
          </Space>
        )
      }
    >
      <Spin spinning={loading}>
        <ProForm form={form} submitter={false} layout="vertical" readonly={readOnly}>
          <ProFormText name="name" label="名称" rules={[{ required: true, message: '请输入名称' }]} />
          <ProFormText
            name="slug"
            label="Slug"
            extra="留空将根据名称自动生成"
            rules={[
              {
                validator: (_, value) => {
                  if (!value || !String(value).trim()) {
                    return Promise.resolve();
                  }
                  if (!SLUG_PATTERN.test(String(value).trim())) {
                    return Promise.reject(new Error('仅允许小写字母、数字和连字符'));
                  }
                  return Promise.resolve();
                },
              },
            ]}
          />
          <ProFormText
            name="baseUrl"
            label="Base URL"
            rules={[{ required: true, message: '请输入 Base URL' }]}
          />
          {showBrowserOption ? (
            <ProFormSwitch
              name="apiKeyBrowserOnly"
              label="只存储API Key在浏览器"
              extra="开启后密钥只留在本浏览器，不写入数据库。换浏览器或清除站点数据后需要重新填写"
            />
          ) : null}
          <ProFormText.Password
            name="apiKey"
            label="API Key"
            rules={[
              {
                validator: (_, value) => {
                  const browserOnly = Boolean(form.getFieldValue('apiKeyBrowserOnly'));
                  const nextValue = typeof value === 'string' ? value.trim() : '';
                  const hasNewValue = Boolean(nextValue) && !isMaskedSecret(nextValue);
                  if (mode === 'create' && !nextValue) {
                    return Promise.reject(new Error('请输入 API Key'));
                  }
                  if (mode === 'edit' && maskedApiKey && !nextValue) {
                    return Promise.reject(
                      new Error('API Key 不能为空；保持掩码不变表示不修改'),
                    );
                  }
                  if (mode === 'edit' && browserOnly && !storedInBrowser && !hasNewValue) {
                    return Promise.reject(new Error('改为只存在浏览器时需要重新输入 API Key'));
                  }
                  if (mode === 'edit' && !browserOnly && storedInBrowser && !hasNewValue) {
                    return Promise.reject(new Error('改为保存到数据库时需要输入 API Key'));
                  }
                  return Promise.resolve();
                },
              },
            ]}
            fieldProps={{ visibilityToggle: !readOnly }}
            extra={
              mode === 'create'
                ? (apiKeyBrowserOnly ? '不会提交到服务器，只写入本浏览器' : undefined)
                : apiKeyBrowserOnly
                  ? (storedInBrowser
                      ? '密钥只保存在本浏览器，显示为掩码；保持掩码不变表示不修改，输入新密钥会覆盖本机保存的值'
                      : '改为只存在浏览器时需要重新输入 API Key；保存后不会写入数据库')
                  : apiKeyConfigured
                    ? (maskedApiKey
                        ? '已保存的密钥以掩码显示（头尾可见），保持掩码不变表示不修改；输入新密钥会覆盖原密钥'
                        : '已保存的 API Key 无法回显；直接输入新密钥会覆盖原密钥')
                    : '尚未配置 API Key；输入后保存'
            }
          />
          <ProFormSelect
            name="adapterType"
            label="适配器类型"
            options={ADAPTER_TYPE_OPTIONS}
            rules={[{ required: true, message: '请选择适配器类型' }]}
          />
          {mode !== 'create' && <ProFormSwitch name="isActive" label="启用" />}
        </ProForm>
      </Spin>
    </PageContainer>
  );
};

export default ProviderFormPage;
