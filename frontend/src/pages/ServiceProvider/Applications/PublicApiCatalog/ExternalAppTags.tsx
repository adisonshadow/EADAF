import { Tag, Tooltip } from 'antd';
import React from 'react';

export type ExternalAppTagItem = { id: string; name: string };

/**
 * 外部应用标签配色：按出现顺序分配，保证不同的外部应用颜色不同（超过色板再循环）。
 * 刻意不用蓝色系（blue/geekblue）：标签紧跟在蓝色 API 图标后面，蓝色会和图标混在一起。
 */
export const EXTERNAL_APP_TAG_COLORS = [
  'green',
  'orange',
  'purple',
  'cyan',
  'magenta',
  'volcano',
  'lime',
];

export function buildExternalAppColorMap(apps: ExternalAppTagItem[]): Map<string, string> {
  const map = new Map<string, string>();
  apps.forEach((app) => {
    if (!app.id || map.has(app.id)) return;
    map.set(app.id, EXTERNAL_APP_TAG_COLORS[map.size % EXTERNAL_APP_TAG_COLORS.length]);
  });
  return map;
}

/** 应用名称最多显示 3 个字，超出用省略号（按字符而不是 UTF-16 单元截取） */
export function truncateAppName(name: string): string {
  const chars = Array.from(String(name || '').trim());
  if (!chars.length) return '';
  return chars.length > 3 ? `${chars.slice(0, 3).join('')}…` : chars.join('');
}

/**
 * 树/列表里 API 名称前的标签：每个绑定的外部应用一个标签（不同应用不同颜色）。
 * 业务 API 与推送外部共用，保证两处样式一致。
 */
export function ExternalAppTags({
  apps,
  colorOf,
}: {
  apps?: ExternalAppTagItem[];
  colorOf: (appId: string) => string;
}) {
  if (!apps?.length) return null;
  return (
    <>
      {apps.map((app) => (
        <Tooltip key={app.id || app.name} title={`${app.name}（外部应用）`}>
          <Tag color={colorOf(app.id) || 'green'} style={{ marginRight: 6 }}>
            {truncateAppName(app.name)}
          </Tag>
        </Tooltip>
      ))}
    </>
  );
}
