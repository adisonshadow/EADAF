import { useCallback, useEffect, useState } from 'react';
import { getApplications } from '@/services/EADAF/api/applications';

export interface ApplicationOption {
  /** 下拉展示：只显示应用名 */
  label: string;
  value: string;
  name?: string;
}

/**
 * 应用下拉选项（第三方集成密钥、外部应用访问、推送外部绑定应用共用）。
 *
 * 约定：**只显示应用名**，不显示 code / application_id——这几处都是给业务人员
 * 选「哪个应用能调 / 用哪个应用的密钥」，编码对他们没有意义。
 */
export function useApplicationOptions() {
  const [applicationOptions, setApplicationOptions] = useState<ApplicationOption[]>([]);
  const [applicationOptionsLoading, setApplicationOptionsLoading] = useState(false);

  const loadApplications = useCallback(async () => {
    setApplicationOptionsLoading(true);
    try {
      const res = await getApplications({ page: 1, size: -1, status: 'ACTIVE' });
      const items = res.data?.items || [];
      setApplicationOptions(
        items
          .filter((item) => item.status === 'ACTIVE' && Boolean(item.application_id))
          .map((item) => ({
            label: item.name || item.code || String(item.application_id),
            value: String(item.application_id),
            name: item.name,
          })),
      );
    } catch {
      setApplicationOptions([]);
    } finally {
      setApplicationOptionsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadApplications();
  }, [loadApplications]);

  return {
    applicationOptions,
    applicationOptionsLoading,
    reloadApplicationOptions: loadApplications,
  };
}
