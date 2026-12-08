import { request } from '@/utils/request';

const BASE = '/api/v1/admin/api-services';

/** 允许的 EADAF 平台应用（service_provider 里基于平台开发的应用） */
export type PlatformApplicationOption = {
  id: string;
  code: string;
  name: string;
  /** 应用的数据 API 范围：用于「当前域对应的应用」默认勾选 */
  domainCodes: string[];
  serviceCodes: string[];
};

/** 允许的第三方应用（system/integration-key 里登记的外部系统） */
export type ThirdPartyApplicationOption = {
  id: string;
  code: string;
  name: string;
  status?: string;
  isDefault?: boolean;
  /** 归属平台应用（授权枢轴，仅展示用） */
  applicationId?: string;
  applicationName?: string;
};

export type ApiServiceAccessRuleOptions = {
  platformApplications: PlatformApplicationOption[];
  thirdPartyApplications: ThirdPartyApplicationOption[];
};

/** API 服务「对外访问」可选项：平台应用 + 第三方应用 */
export async function getApiServiceAccessRuleOptions() {
  return request<{ code: number; message: string; data: ApiServiceAccessRuleOptions }>(
    `${BASE}/access-rule-options`,
    { method: 'GET' },
  );
}
