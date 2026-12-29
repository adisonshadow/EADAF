import { useCallback, useEffect, useState } from 'react';
import { getApplications } from '@/services/EADAF/api/applications';

export interface ApplicationOption {
  /** 下拉展示：只显示应用名 */
  label: string;
  value: string;
  name?: string;
}

/**
 * **平台应用**下拉选项（从 service_provider 应用列表取）：
 * 外部应用的「归属平台应用」等场景复用它（推送外部的绑定已改为直接选外部应用）。
 *
 * 注意：外部应用（第三方系统）不走这里，用 system/integration-key 的集成密钥。
 *
 * 约定：**只显示应用名**，不显示 code / application_id——业务人员只需要认出是哪个应用。
 */
export function useApplicationOptions(options: { includeInactive?: boolean } = {}) {
  const includeInactive = options.includeInactive === true;
  const [applicationOptions, setApplicationOptions] = useState<ApplicationOption[]>([]);
  const [applicationOptionsLoading, setApplicationOptionsLoading] = useState(false);

  const loadApplications = useCallback(async () => {
    setApplicationOptionsLoading(true);
    try {
      const res = await getApplications({
        page: 1,
        size: -1,
        ...(includeInactive ? {} : { status: 'ACTIVE' }),
      });
      const items = res.data?.items || [];
      setApplicationOptions(
        items
          .filter((item) => Boolean(item.application_id) && (includeInactive || item.status === 'ACTIVE'))
          .map((item) => ({
            label: `${item.name || item.code || String(item.application_id)}${
              includeInactive && item.status && item.status !== 'ACTIVE'
                ? `（${item.status === 'DISABLED' ? '已停用' : item.status === 'ARCHIVED' ? '已归档' : item.status}）`
                : ''
            }`,
            value: String(item.application_id),
            name: item.name,
          })),
      );
    } catch {
      setApplicationOptions([]);
    } finally {
      setApplicationOptionsLoading(false);
    }
  }, [includeInactive]);

  useEffect(() => {
    void loadApplications();
  }, [loadApplications]);

  return {
    applicationOptions,
    applicationOptionsLoading,
    reloadApplicationOptions: loadApplications,
  };
}
