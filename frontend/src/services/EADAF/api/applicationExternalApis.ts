// @ts-ignore
/* eslint-disable */
import { request } from '@/utils/request';

const BASE = '/api/v1/applications';

/** 外部接口列表（应用详情 → 外部接口 Tab） */
export async function getApplicationExternalApis(
  applicationId: string,
  options?: { [key: string]: any },
) {
  return request<{
    code?: number;
    message?: string;
    data?: { items?: API.ApplicationExternalApiItem[] };
  }>(`${BASE}/${applicationId}/external-apis`, {
    method: 'GET',
    ...(options || {}),
  });
}

/** 登记一条外部接口；同应用下 method + path 唯一（重复返回 409） */
export async function postApplicationExternalApi(
  applicationId: string,
  body: API.ApplicationExternalApiInput,
  options?: { [key: string]: any },
) {
  return request<{
    code?: number;
    message?: string;
    data?: { item?: API.ApplicationExternalApiItem };
  }>(`${BASE}/${applicationId}/external-apis`, {
    method: 'POST',
    data: body,
    ...(options || {}),
  });
}

/** 更新一条外部接口 */
export async function putApplicationExternalApi(
  applicationId: string,
  apiId: string,
  body: API.ApplicationExternalApiInput,
  options?: { [key: string]: any },
) {
  return request<{
    code?: number;
    message?: string;
    data?: { item?: API.ApplicationExternalApiItem };
  }>(`${BASE}/${applicationId}/external-apis/${apiId}`, {
    method: 'PUT',
    data: body,
    ...(options || {}),
  });
}

/** 删除一条外部接口 */
export async function deleteApplicationExternalApi(
  applicationId: string,
  apiId: string,
  options?: { [key: string]: any },
) {
  return request<{
    code?: number;
    message?: string;
    data?: { id?: string; applicationId?: string };
  }>(`${BASE}/${applicationId}/external-apis/${apiId}`, {
    method: 'DELETE',
    ...(options || {}),
  });
}
