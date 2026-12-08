// @ts-ignore
import { request } from '@/utils/request';

const BASE = '/api/v1/system/integration-keys';

/** 集成密钥列表 + 总开关 */
export async function getIntegrationKeys(params: {
  applicationId?: string;
  status?: API.IntegrationKeyStatus;
} = {}) {
  return request<{
    code: number;
    message: string;
    data: API.IntegrationKeyList;
  }>(BASE, { method: 'GET', params });
}

/** 签发集成密钥（明文在本次响应返回，之后仍可由超管随时查看） */
export async function postIntegrationKey(body: API.IntegrationKeyCreateInput) {
  return request<{
    code: number;
    message: string;
    data: API.IntegrationKeyCreated;
  }>(BASE, { method: 'POST', data: body });
}

/** 详情：含该应用当前可调用的服务（派生自各服务的访问限制） */
export async function getIntegrationKey(id: string) {
  return request<{
    code: number;
    message: string;
    data: API.IntegrationKeyDetail;
  }>(`${BASE}/${id}`, { method: 'GET' });
}

/** 查看完整明文（仅超级管理员；响应 no-store） */
export async function getIntegrationKeySecret(id: string) {
  return request<{
    code: number;
    message: string;
    data: { secret: string; item: API.IntegrationKeyItem };
  }>(`${BASE}/${id}/secret`, { method: 'GET' });
}

/** 编辑：名称 / 备注 / 过期时间 / 每分钟上限 / 默认标记（不涉及授权） */
export async function putIntegrationKey(id: string, body: API.IntegrationKeyUpdateInput) {
  return request<{
    code: number;
    message: string;
    data: API.IntegrationKeyItem;
  }>(`${BASE}/${id}`, { method: 'PUT', data: body });
}

/** 启用 / 禁用（立即生效） */
export async function postIntegrationKeyStatus(id: string, status: API.IntegrationKeyStatus) {
  return request<{
    code: number;
    message: string;
    data: API.IntegrationKeyItem;
  }>(`${BASE}/${id}/status`, { method: 'POST', data: { status } });
}

/** 重新生成同一把密钥的明文（key_id 与授权不变，旧明文立即失效；仅超级管理员） */
export async function postIntegrationKeyRegenerate(id: string) {
  return request<{
    code: number;
    message: string;
    data: API.IntegrationKeyItem & { secret: string };
  }>(`${BASE}/${id}/regenerate`, { method: 'POST' });
}

/** 删除（立即失效） */
export async function deleteIntegrationKey(id: string) {
  return request<{
    code: number;
    message: string;
    data: { id: string; applicationId: string };
  }>(`${BASE}/${id}`, { method: 'DELETE' });
}
