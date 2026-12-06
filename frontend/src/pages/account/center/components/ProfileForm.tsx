import React from 'react';
import { Form, Input, Button, Select } from 'antd';
import { message } from '@/utils/antdAppApis';
import { useInitialState } from '@/providers/InitialStateProvider';
import { putAuthProfile } from '@/services/EADAF/api/auth';
import { getApiErrorMessage } from '@/utils/apiResponse';
import AvatarUpload from '@/components/AvatarUpload';
import { genderEnum } from '@/enums';
import { normalizeUploadFileId } from '@/utils/image';

interface ProfileFormProps {
  onSuccess: () => void;
}

const ProfileForm: React.FC<ProfileFormProps> = ({ onSuccess }) => {
  const { initialState, refresh } = useInitialState();
  const [form] = Form.useForm();
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    if (initialState?.currentUser) {
      form.setFieldsValue({
        name: initialState.currentUser.name,
        email: initialState.currentUser.email,
        phone: initialState.currentUser.phone,
        gender: initialState.currentUser.gender,
        avatar: normalizeUploadFileId(initialState.currentUser.avatar),
      });
    }
  }, [initialState?.currentUser, form]);

  const handleSubmit = async (values: any) => {
    try {
      setLoading(true);
      // 走「改自己」的接口（PUT /auth/profile）：PUT /users/:id 是管理面接口，
      // 受内置 API 访问限制，普通成员会被 403，改不了自己的资料。
      const response = await putAuthProfile(
        {
          name: values.name,
          email: values.email?.trim() || null,
          phone: values.phone || null,
          gender: values.gender || null,
          avatar: normalizeUploadFileId(values.avatar) || null,
        },
        { skipErrorHandler: true },
      );

      if (response.code === 200) {
        message.success('个人资料更新成功');
        await refresh();
        onSuccess();
      } else {
        message.error(response.message || '更新失败');
      }
    } catch (error: any) {
      message.error(getApiErrorMessage(error, '更新失败'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Form
      form={form}
      layout="vertical"
      onFinish={handleSubmit}
      style={{ maxWidth: 400, margin: '0 auto' }}
    >
      <Form.Item
        label="头像"
        name="avatar"
      >
        <AvatarUpload />
      </Form.Item>
      <Form.Item
        name="name"
        label="姓名"
        rules={[{ required: true, message: '请输入姓名' }]}
      >
        <Input placeholder="请输入姓名" />
      </Form.Item>
      <Form.Item
        name="email"
        label="邮箱"
        extra="设置邮箱可用于找回密码和接收通知，非必填。"
        rules={[{ type: 'email', message: '请输入有效的邮箱地址' }]}
      >
        <Input placeholder="请输入邮箱（可选）" allowClear />
      </Form.Item>
      <Form.Item
        name="phone"
        label="手机号"
        rules={[
          { required: true, message: '请输入手机号' },
          { pattern: /^1[3-9]\d{9}$/, message: '请输入有效的手机号' },
        ]}
      >
        <Input placeholder="请输入手机号" />
      </Form.Item>
      <Form.Item
        name="gender"
        label="性别"
        rules={[{ required: true, message: '请选择性别' }]}
      >
        <Select
          placeholder="请选择性别"
          options={Object.entries(genderEnum).map(([value, { text }]) => ({
            value,
            label: text,
          }))}
          allowClear
        />
      </Form.Item>
      <Form.Item>
        <Button type="primary" htmlType="submit" loading={loading} block>
          保存修改
        </Button>
      </Form.Item>
    </Form>
  );
};

export default ProfileForm; 