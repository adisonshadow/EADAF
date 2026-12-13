import { AppIcon, type IconName } from '@/components/AppIcon';
import { useUiTheme, type UiThemePreference } from '@/theme/uiTheme';
import type { MenuProps } from 'antd';
import { Button, Dropdown } from 'antd';

/**
 * 界面主题切换（公开文档页页头用）。
 *
 * 三个偏好：系统 / 浅色 / 深色，默认系统；真正应用的只有浅色、深色两种，
 * 「系统」按操作系统 prefers-color-scheme 解析（见 @/theme/uiTheme）。
 * 偏好存在浏览器本地（userHabit），与管理台「系统设置 → 样式 → 界面主题」同一份。
 */
const THEME_MODES: Array<{
  value: UiThemePreference;
  label: string;
  icon: IconName;
}> = [
  { value: 'system', label: '系统', icon: 'tabler:sun-moon' },
  { value: 'light', label: '浅色', icon: 'tabler:sun' },
  { value: 'dark', label: '深色', icon: 'tabler:moon' },
];

export interface UiThemeSwitchProps {
  /** 深色横幅页头里用 ghost 主按钮（默认）；浅色页头可传 false */
  ghost?: boolean;
}

export function UiThemeSwitch({ ghost = true }: UiThemeSwitchProps) {
  const { preference, resolved, setPreference } = useUiTheme();
  const current =
    THEME_MODES.find((mode) => mode.value === preference) ?? THEME_MODES[0];
  const hint =
    preference === 'system'
      ? `系统（当前${resolved === 'dark' ? '深色' : '浅色'}）`
      : current.label;

  const menu: MenuProps = {
    items: THEME_MODES.map((mode) => ({
      key: mode.value,
      icon: <AppIcon icon={mode.icon} />,
      label: mode.label,
    })),
    selectable: true,
    selectedKeys: [preference],
    onClick: ({ key }) => setPreference(key as UiThemePreference),
  };

  return (
    <Dropdown trigger={['click']} placement="bottomRight" menu={menu}>
      <Button
        type="primary"
        ghost={ghost}
        size="small"
        icon={<AppIcon icon={current.icon} />}
        title={`界面主题：${hint}`}
        aria-label={`界面主题：${hint}`}
      >
        {current.label}
      </Button>
    </Dropdown>
  );
}

export default UiThemeSwitch;
