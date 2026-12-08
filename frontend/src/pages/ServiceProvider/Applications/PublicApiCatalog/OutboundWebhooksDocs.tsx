import { ApiOutlined, PartitionOutlined } from '@ant-design/icons';
import { Alert, Collapse, Spin, Tag, Tree, Typography } from 'antd';
import type { DataNode } from 'antd/es/tree';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  getApplicationsPublicApiCatalog,
  type ApplicationApiCatalogTreeNode,
  type OutboundWebhookCatalogItem,
} from '@/services/EADAF/api/applicationsPublic';
import { getApiData, getApiErrorMessage, isApiSuccess } from '@/utils/apiResponse';
import {
  ExternalAppTags,
  buildExternalAppColorMap,
  type ExternalAppTagItem,
} from './ExternalAppTags';
import './index.css';

const { Text, Paragraph } = Typography;

function methodClass(method?: string) {
  return `application-api-catalog__method application-api-catalog__method--${(method || 'post').toLowerCase()}`;
}

function collectApiCodes(nodes: ApplicationApiCatalogTreeNode[]): string[] {
  const codes: string[] = [];
  const walk = (items: ApplicationApiCatalogTreeNode[]) => {
    items.forEach((node) => {
      if (node.isApiNode) codes.push(node.code);
      if (node.children?.length) walk(node.children);
    });
  };
  walk(nodes);
  return codes;
}

function toTreeNodes(
  items: ApplicationApiCatalogTreeNode[],
  externalApps?: Map<string, ExternalAppTagItem[]>,
  colorOf?: (appId: string) => string,
): DataNode[] {
  return items.map((item) => ({
    key: item.code,
    title: item.isApiNode ? (
      <span>
        <ApiOutlined style={{ marginRight: 6, color: '#1677ff' }} />
        {/* 与业务 API 同款：绑定的外部应用标签（最多 3 个字，不同应用不同颜色） */}
        <ExternalAppTags apps={externalApps?.get(item.code)} colorOf={colorOf || (() => 'green')} />
        {item.name}
      </span>
    ) : (
      <span>
        <PartitionOutlined style={{ marginRight: 6 }} />
        <Text strong>{item.name}</Text>
        {item.serviceCount != null ? (
          <Text type="secondary" style={{ marginLeft: 6, fontSize: 12 }}>
            ({item.serviceCount})
          </Text>
        ) : null}
      </span>
    ),
    selectable: !!item.isApiNode,
    isLeaf: !!item.isApiNode,
    children: item.children?.length
      ? toTreeNodes(item.children, externalApps, colorOf)
      : undefined,
  }));
}

function OutboundWebhookDetail({ item }: { item: OutboundWebhookCatalogItem }) {
  const responseConfig = item.responseConfig;
  const exceptionRules = responseConfig?.exception?.rules || [];

  return (
    <div className="application-api-catalog__detail">
      <h1 className="application-api-catalog__service-title">{item.name || item.code}</h1>
      <div className="application-api-catalog__service-meta">
        <div>
          <Text code>{item.code}</Text>
          {item.status ? <Tag style={{ marginLeft: 8 }}>{item.status}</Tag> : null}
        </div>
        {item.description ? <Paragraph style={{ marginTop: 8 }}>{item.description}</Paragraph> : null}
        <div style={{ marginTop: 12 }}>
          <div className="application-api-catalog__operation-head" style={{ cursor: 'default' }}>
            <span className={methodClass(item.httpMethod)}>{item.httpMethod || 'POST'}</span>
            <span className="application-api-catalog__path">{item.targetUrl}</span>
          </div>
        </div>
        <div style={{ marginTop: 12 }}>
          <Text type="secondary">触发方式：</Text>
          <Text>{item.triggerType || 'api_hook'}</Text>
          {item.triggerApiServiceCode ? (
            <>
              <Text type="secondary" style={{ margin: '0 8px' }}>·</Text>
              <Text type="secondary">绑定业务 API：</Text>
              <Text code>{item.triggerApiServiceCode}</Text>
            </>
          ) : null}
        </div>
        <div style={{ marginTop: 8 }}>
          <Text type="secondary">鉴权：</Text>
          <Text>
            {!item.authType || item.authType === 'none'
              ? '无'
              : `${item.authType}${item.authSecretSet ? '（已配置密钥）' : ''}${
                item.authKeyName ? ` · ${item.authKeyName}` : ''
              }${item.authSendMode ? ` · ${item.authSendMode}` : ''}`}
          </Text>
        </div>
      </div>

      <Collapse
        style={{ marginTop: 16 }}
        defaultActiveKey={['request', 'response']}
        items={[
          {
            key: 'request',
            label: '请求契约',
            children: (
              <>
                {item.requestStructure ? (
                  <>
                    <Text strong style={{ display: 'block', marginBottom: 8 }}>请求结构（TypeScript）</Text>
                    <pre className="application-api-catalog__code-block">{item.requestStructure}</pre>
                  </>
                ) : (
                  <Text type="secondary">未配置请求结构</Text>
                )}
                {item.requestExample ? (
                  <>
                    <Text strong style={{ display: 'block', margin: '16px 0 8px' }}>请求 Demo（JSON）</Text>
                    <pre className="application-api-catalog__code-block">{item.requestExample}</pre>
                  </>
                ) : null}
              </>
            ),
          },
          {
            key: 'response',
            label: '响应契约与异常规则',
            children: (
              <>
                {responseConfig?.success?.example != null ? (
                  <>
                    <Text strong style={{ display: 'block', marginBottom: 8 }}>成功 Example</Text>
                    <pre className="application-api-catalog__code-block">
                      {JSON.stringify(responseConfig.success.example, null, 2)}
                    </pre>
                  </>
                ) : null}
                {responseConfig?.exception?.example != null ? (
                  <>
                    <Text strong style={{ display: 'block', margin: '16px 0 8px' }}>异常 Example</Text>
                    <pre className="application-api-catalog__code-block">
                      {JSON.stringify(responseConfig.exception.example, null, 2)}
                    </pre>
                  </>
                ) : null}
                <div style={{ marginTop: 12 }}>
                  <Text strong style={{ display: 'block', marginBottom: 8 }}>异常判定规则</Text>
                  {exceptionRules.length ? (
                    exceptionRules.map((rule) => <Tag key={rule}>{rule}</Tag>)
                  ) : (
                    <Text type="secondary">未配置字段规则</Text>
                  )}
                  {responseConfig?.httpStatusAsException !== false ? (
                    <Tag color="orange" style={{ marginLeft: 4 }}>HTTP 非 2xx</Tag>
                  ) : null}
                </div>
              </>
            ),
          },
        ]}
      />
    </div>
  );
}

/**
 * 推送外部（出站）文档正文。
 *
 * 嵌进应用 API 文档页的「推送外部」分类（URL `/api-docs/outbound-webhooks`），
 * 分类切换条与页头由父页面提供，这里只渲染左侧树 + 右侧明细。
 */
export const OutboundWebhooksDocsContent: React.FC<{
  code: string;
  /** 与业务 API 共用同一套外部应用配色（父页面按整个目录分配） */
  externalAppColorOf?: (appId: string) => string;
}> = ({ code, externalAppColorOf }) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [webhooks, setWebhooks] = useState<OutboundWebhookCatalogItem[]>([]);
  const [tree, setTree] = useState<ApplicationApiCatalogTreeNode[]>([]);
  const [selectedCode, setSelectedCode] = useState<string | undefined>();

  useEffect(() => {
    if (!code) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await getApplicationsPublicApiCatalog(code, { skipErrorHandler: true });
        if (cancelled) return;
        if (!isApiSuccess(res)) {
          setError(getApiErrorMessage(res, '加载推送外部失败'));
          return;
        }
        const data = getApiData(res);
        const list = data?.outboundWebhooks || [];
        const treeData = data?.outboundWebhookTree || [];
        setWebhooks(list);
        setTree(treeData);
        const leafCodes = collectApiCodes(treeData);
        const first = leafCodes[0] || list[0]?.code;
        setSelectedCode(first);
      } catch (err) {
        if (!cancelled) setError(getApiErrorMessage(err, '加载推送外部失败'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code]);

  // 每条推送绑定的外部应用（集成密钥）→ 树节点标签
  const externalAppsByCode = useMemo(() => {
    const map = new Map<string, ExternalAppTagItem[]>();
    webhooks.forEach((webhook) => {
      const apps = (webhook.boundExternalApplications || [])
        .map((app) => ({ id: String(app.id), name: String(app.name || '').trim() }))
        .filter((app) => app.name);
      if (apps.length) map.set(webhook.code, apps);
    });
    return map;
  }, [webhooks]);

  // 单独渲染时（没有父页面配色）本地兜底，保证同一外部应用颜色稳定
  const localColorMap = useMemo(() => {
    const ordered: ExternalAppTagItem[] = [];
    externalAppsByCode.forEach((apps) => ordered.push(...apps));
    return buildExternalAppColorMap(ordered);
  }, [externalAppsByCode]);
  const colorOf = useCallback(
    (appId: string) => (externalAppColorOf ? externalAppColorOf(appId) : (localColorMap.get(appId) || 'green')),
    [externalAppColorOf, localColorMap],
  );

  const treeNodes = useMemo(
    () => toTreeNodes(tree, externalAppsByCode, colorOf),
    [tree, externalAppsByCode, colorOf],
  );
  const selected = useMemo(
    () => webhooks.find((w) => w.code === selectedCode),
    [webhooks, selectedCode],
  );

  if (loading) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 0 }}>
        <Spin size="large" description="加载推送外部..." />
      </div>
    );
  }

  if (error) {
    return (
      <div style={{ padding: 24 }}>
        <Alert type="error" showIcon message={error} />
      </div>
    );
  }

  return (
    <div className="application-api-catalog__body">
      <aside className="application-api-catalog__sidebar application-api-catalog__tree">
        {treeNodes.length ? (
          <Tree
            showLine
            defaultExpandAll
            motion={false}
            selectedKeys={selectedCode ? [selectedCode] : []}
            treeData={treeNodes}
            onSelect={(keys) => {
              const key = keys[0] as string | undefined;
              if (key) setSelectedCode(key);
            }}
          />
        ) : (
          <Text type="secondary">
            该应用还没有配置推送外部；在「API 与集成 → 推送外部」里创建并发布后，会自动出现在这里
          </Text>
        )}
      </aside>
      <main className="application-api-catalog__content">
        {selected ? (
          <OutboundWebhookDetail item={selected} />
        ) : (
          <Text type="secondary">请从左侧选择一项推送外部</Text>
        )}
      </main>
    </div>
  );
};
