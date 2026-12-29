import { Space, Tag, Tooltip } from 'antd';
import type { GrantEntry, GrantSummary } from '@/services/EADAF/api/userPermissions';
import { summarizeGrants } from '../utils/grants';

export interface GrantSummaryTagsProps {
  grants?: GrantEntry[];
  fallback?: GrantSummary | string | null;
}

/** 已开通情况摘要（来源计数标签） */
const GrantSummaryTags: React.FC<GrantSummaryTagsProps> = ({ grants, fallback }) => {
  const summary = summarizeGrants(grants, fallback);
  if (!summary.allUsers && !summary.roleCount && !summary.userCount && !summary.departmentCount && !summary.dutyCount && !summary.appBoundOrg) {
    return <Tag color="default">未开通</Tag>;
  }
  return (
    <Tooltip title={summary.text}>
      <Space size={[4, 4]} wrap>
        {summary.allUsers ? <Tag color="green" style={{ margin: 0 }}>全部登录用户</Tag> : null}
        {summary.roleCount > 0 ? <Tag color="purple" style={{ margin: 0 }}>{summary.roleCount} 个角色</Tag> : null}
        {summary.userCount > 0 ? <Tag color="blue" style={{ margin: 0 }}>{summary.userCount} 个用户</Tag> : null}
        {summary.departmentCount > 0 ? <Tag color="geekblue" style={{ margin: 0 }}>{summary.departmentCount} 个组织</Tag> : null}
        {summary.dutyCount > 0 ? <Tag color="gold" style={{ margin: 0 }}>{summary.dutyCount} 个职责</Tag> : null}
        {summary.appBoundOrg ? <Tag color="orange" style={{ margin: 0 }}>随应用组织范围</Tag> : null}
      </Space>
    </Tooltip>
  );
};

export default GrantSummaryTags;
