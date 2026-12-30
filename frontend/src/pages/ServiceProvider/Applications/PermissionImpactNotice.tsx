import { Alert, Tag, Typography } from 'antd';
import type { NormalizedUserAccessImpact } from './permissionUtils';

const { Text } = Typography;

export function hasUserAccessImpact(
  impact: NormalizedUserAccessImpact | null | undefined,
): boolean {
  if (!impact) return false;
  return (
    impact.addedBusinessApis.length > 0 ||
    impact.removedBusinessApis.length > 0 ||
    impact.notes.length > 0
  );
}

/**
 * 「随应用组织范围」用户访问影响提示。
 * 应用权限里的业务 API 变化会经 app_bound_org 来源改变本应用 SSO 用户可调用的业务 API 范围，
 * 保存 / 导入预览 / 导入结果都必须显式展示，不能只说「应用权限不影响用户权限」。
 */
export const PermissionImpactNotice: React.FC<{
  impact: NormalizedUserAccessImpact | null | undefined;
  title?: string;
}> = ({ impact, title = '用户访问影响（随应用组织范围来源）' }) => {
  if (!impact) return null;
  const { addedBusinessApis, removedBusinessApis, notes } = impact;
  if (!addedBusinessApis.length && !removedBusinessApis.length && !notes.length) return null;

  return (
    <Alert
      type="warning"
      showIcon
      style={{ marginBottom: 12 }}
      message={title}
      description={
        <div
          style={{
            fontSize: 12,
            lineHeight: 1.8,
            height: 180,
            overflowY: 'auto',
            paddingRight: 4,
          }}
        >
          {addedBusinessApis.length ? (
            <div>
              <Text strong>新增业务 API：</Text>
              {addedBusinessApis.map((code) => (
                <Tag key={`added-${code}`} color="green" style={{ marginInlineEnd: 4 }}>
                  {code}
                </Tag>
              ))}
              <div>
                若这些 API 带有「随应用组织范围」来源，本应用 SSO 用户可调用范围会随之扩大。
              </div>
            </div>
          ) : null}
          {removedBusinessApis.length ? (
            <div style={{ marginTop: addedBusinessApis.length ? 4 : 0 }}>
              <Text strong>移除业务 API：</Text>
              {removedBusinessApis.map((code) => (
                <Tag key={`removed-${code}`} color="red" style={{ marginInlineEnd: 4 }}>
                  {code}
                </Tag>
              ))}
              <div>
                若这些 API 带有「随应用组织范围」来源，本应用 SSO 用户可调用范围会随之缩小。
              </div>
            </div>
          ) : null}
          {notes.map((note, index) => (
            <div key={`impact-note-${index}`}>{note}</div>
          ))}
        </div>
      }
    />
  );
};

export default PermissionImpactNotice;
