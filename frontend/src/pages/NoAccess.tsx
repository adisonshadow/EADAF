import { Result } from 'antd';

/** 已登录但没有任何可见菜单时的空状态（比 403 更友好） */
export default function NoAccess() {
  return (
    <div style={{ display: 'flex', justifyContent: 'center', padding: '64px 16px' }}>
      <Result
        status="info"
        title="当前账号还没有被分配任何功能"
        subTitle="请联系管理员为你分配角色或菜单权限；如果刚调整过权限，请重新登录后再试。"
      />
    </div>
  );
}
