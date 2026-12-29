export interface Permission {
  permission_id: string;
  name: string;
  code: string;
}

export interface Role {
  role_id: string;
  role_name: string;
  code: string;
  description?: string;
  status: 'ACTIVE' | 'ARCHIVED';
  parent_id?: string;
  created_at?: string;
  updated_at?: string;
  _searchText?: string;
  children?: Role[];
  permissions?: Permission[];
  /** 已绑定的平台应用（角色可被这些应用在创建/编辑用户时分配） */
  applications?: Array<{
    application_id: string;
    code?: string;
    name?: string;
    status?: string;
  }>;
  application_ids?: string[];
}

export interface RoleResponse {
  code: number;
  message: string;
  data: {
    items: Role[];
    total: number;
  };
}

export interface RoleDetailResponse {
  code: number;
  message: string;
  data: Role;
}
