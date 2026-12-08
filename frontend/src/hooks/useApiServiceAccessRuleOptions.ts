import { useCallback, useEffect, useState } from 'react';
import {
  getApiServiceAccessRuleOptions,
  type ApiServiceAccessRuleOptions,
} from '@/services/EADAF/api/apiServiceAccessRules';
import { getApiData, isApiSuccess } from '@/utils/apiResponse';

const EMPTY: ApiServiceAccessRuleOptions = {
  platformApplications: [],
  thirdPartyApplications: [],
};

/**
 * API 服务「对外访问」选项：
 * - platformApplications：允许的 EADAF 平台应用（带 api_data_scope，用于当前域默认选中）；
 * - thirdPartyApplications：允许的第三方应用（集成密钥）。
 */
export function useApiServiceAccessRuleOptions() {
  const [options, setOptions] = useState<ApiServiceAccessRuleOptions>(EMPTY);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getApiServiceAccessRuleOptions();
      const data = getApiData<ApiServiceAccessRuleOptions>(res);
      if (isApiSuccess(res) && data) {
        setOptions({
          platformApplications: data.platformApplications || [],
          thirdPartyApplications: data.thirdPartyApplications || [],
        });
      }
    } catch {
      setOptions(EMPTY);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return { accessRuleOptions: options, accessRuleOptionsLoading: loading, reloadAccessRuleOptions: load };
}
