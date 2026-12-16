import { PageContainer } from '@ant-design/pro-components';
import { Input, Modal, Space, Table, Typography } from 'antd';
import { message } from '@/utils/antdAppApis';
import { AppIcon } from '@/components/AppIcon';
import { TableActionButton } from '@/components/TableActions';
import React, { useCallback, useEffect, useState } from 'react';
import {
  getThreeMemberApprovals,
  postThreeMemberApprovalDecision,
  type ThreeMemberApproval,
} from '@/services/EADAF/api/threeMemberApprovals';
import { getApiData, isApiSuccess } from '@/utils/apiResponse';
import { useInitialState } from '@/providers/InitialStateProvider';
import dayjs from 'dayjs';

const ACTION_LABEL: Record<string, string> = {
  restore_backup: '恢复数据库',
  log_rotation: '修改日志滚动',
  user_status: '变更用户状态',
  user_delete: '删除用户',
  reset_password: '重置密码',
  disable_three_member: '关闭三员管理',
};

export default function ThreeMemberApprovalsPage() {
  const { refresh } = useInitialState();
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<ThreeMemberApproval[]>([]);
  const [target, setTarget] = useState<ThreeMemberApproval | null>(null);
  const [decision, setDecision] = useState<'approve' | 'reject'>('approve');
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getThreeMemberApprovals();
      if (isApiSuccess(res)) {
        setItems(getApiData<{ items?: ThreeMemberApproval[] }>(res)?.items || []);
      } else {
        message.error(res.message || '加载审批失败');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const submit = async () => {
    if (!target) return;
    const actionType = target.actionType;
    setSubmitting(true);
    try {
      const res = await postThreeMemberApprovalDecision(target.id, decision, comment);
      if (isApiSuccess(res)) {
        message.success(res.message || '已处理');
        setTarget(null);
        setComment('');
        await load();
        // 关闭三员的申请批准后，当前账号会获得超级管理员角色、菜单也要切回非三员模式
        if (decision === 'approve' && actionType === 'disable_three_member') {
          await refresh();
        }
      } else {
        message.error(res.message || '处理失败');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PageContainer title={<></>}>
      <Typography.Paragraph type="secondary">
        系统管理员提交的恢复、日志滚动、停用/归档/删除用户、重置密码和关闭三员管理，批准后才会执行。
        关闭三员管理批准后，系统管理员和安全保密管理员都会获得超级管理员角色。不能审批自己提交的申请。
      </Typography.Paragraph>
      <Table
        rowKey="id"
        loading={loading}
        dataSource={items}
        pagination={false}
        scroll={{ x: 'max-content' }}
        columns={[
          {
            title: '时间',
            dataIndex: 'createdAt',
            width: 180,
            render: (value) => (value ? dayjs(value).format('YYYY-MM-DD HH:mm:ss') : '—'),
          },
          {
            title: '类型',
            dataIndex: 'actionType',
            width: 140,
            render: (value) => ACTION_LABEL[value] || value,
          },
          { title: '说明', dataIndex: 'summary' },
          {
            title: '提交人',
            dataIndex: 'requesterName',
            width: 140,
            render: (value) => value || '—',
          },
          {
            title: '操作',
            width: 90,
            align: 'center',
            render: (_, record) => (
              <Space size={0}>
                <TableActionButton
                  title="批准"
                  icon={<AppIcon icon="ant-design:check-outlined" />}
                  onClick={() => {
                    setDecision('approve');
                    setComment('');
                    setTarget(record);
                  }}
                />
                <TableActionButton
                  title="驳回"
                  danger
                  icon={<AppIcon icon="ant-design:close-outlined" />}
                  onClick={() => {
                    setDecision('reject');
                    setComment('');
                    setTarget(record);
                  }}
                />
              </Space>
            ),
          },
        ]}
      />
      <Modal
        title={decision === 'approve' ? '批准并执行' : '驳回'}
        open={Boolean(target)}
        confirmLoading={submitting}
        onCancel={() => setTarget(null)}
        onOk={() => void submit()}
      >
        <Typography.Paragraph>{target?.summary}</Typography.Paragraph>
        <Typography.Paragraph type="secondary">
          提交人：{target?.requesterName || '—'}
          {'　'}
          提交时间：{target?.createdAt ? dayjs(target.createdAt).format('YYYY-MM-DD HH:mm:ss') : '—'}
        </Typography.Paragraph>
        <Input.TextArea
          rows={3}
          placeholder="审批意见（可选）"
          value={comment}
          onChange={(event) => setComment(event.target.value)}
        />
      </Modal>
    </PageContainer>
  );
}
