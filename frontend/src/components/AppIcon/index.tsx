import { Icon } from '@iconify/react/offline';
import type { IconProps } from '@iconify/react/offline';
import { ICON_DATA, type IconName } from './icons.generated';

export type { IconName };

export type AppIconProps = Omit<IconProps, 'icon' | 'width' | 'height'> & {
  /** Iconify 图标名，例如 `ant-design:dashboard-filled`；必须是 icons.json 里收录过的 */
  icon: IconName;
  /** 默认 `1em`，与 @ant-design/icons 一致：跟随 antd 控件字号，不会把小按钮撑大 */
  size?: string | number;
};

/**
 * 图标统一入口（Iconify）。
 *
 * - 图标数据来自 `icons.generated.ts`（构建期从 api.iconify.design 抓取并内联），
 *   所以运行时零网络请求，离线部署也能用；新增图标要改 `icons.json` 后跑 `pnpm icons:sync`。
 * - 显式传图标对象而不是名字字符串，避免依赖全局注册表。
 * - Iconify 默认 24px；antd 图标是 1em 跟随父级字号，直接塞进按钮/菜单会变大，
 *   所以这里把尺寸默认收敛成 1em，并开 `inline` 让基线对齐与 antd 图标一致。
 */
export function AppIcon({ icon, size = '1em', style, ...rest }: AppIconProps) {
  return (
    <Icon
      icon={ICON_DATA[icon]}
      width={size}
      height={size}
      inline
      aria-hidden
      style={style}
      {...rest}
    />
  );
}
