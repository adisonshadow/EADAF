#!/usr/bin/env node
/**
 * 把 Iconify 图标数据抓成本地模块，供 AppIcon 离线使用。
 *
 * 为什么不直接在运行时用 @iconify/react 按名字取图标：它默认会请求 api.iconify.design，
 * EADAF 有离线部署场景，断网时那样会整片白屏。所以图标数据在构建期写进包里，
 * 只带用到的几十个图标。
 *
 * 用法：
 *   1. 把图标名加进 frontend/src/components/AppIcon/icons.json
 *   2. pnpm icons:sync
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const iconDir = path.join(repoRoot, 'frontend/src/components/AppIcon');
const namesFile = path.join(iconDir, 'icons.json');
const outFile = path.join(iconDir, 'icons.generated.ts');

const names = JSON.parse(await fs.readFile(namesFile, 'utf8'));

/** api.iconify.design 偶尔很慢（实测出现过头超时），拉取失败重试两次，避免同步整体失败 */
async function fetchWithRetry(url, attempts = 3) {
  for (let i = 1; ; i += 1) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (error) {
      if (i >= attempts) {
        throw new Error(`拉取失败（已重试 ${attempts} 次）：${url}\n${error.message}`);
      }
      console.warn(`[icons:sync] 第 ${i} 次拉取失败，1s 后重试：${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

const byPrefix = new Map();
for (const name of names) {
  const [prefix, iconName] = String(name).split(':');
  if (!prefix || !iconName) throw new Error(`图标名格式不对：${name}`);
  if (!byPrefix.has(prefix)) byPrefix.set(prefix, []);
  byPrefix.get(prefix).push(iconName);
}

const data = {};
for (const [prefix, iconList] of byPrefix) {
  const url = `https://api.iconify.design/${prefix}.json?icons=${iconList.join(',')}`;
  const json = await fetchWithRetry(url);

  const notFound = json.not_found || json.notFound || [];
  if (notFound.length) {
    throw new Error(`${prefix} 里不存在这些图标：${notFound.join(', ')}`);
  }

  for (const iconName of iconList) {
    const alias = json.aliases?.[iconName];
    const raw = json.icons?.[iconName] || (alias && json.icons?.[alias.parent]);
    if (!raw) throw new Error(`${prefix}:${iconName} 没有拿到图标数据`);

    data[`${prefix}:${iconName}`] = {
      body: raw.body,
      width: raw.width ?? alias?.width ?? json.width ?? 24,
      height: raw.height ?? alias?.height ?? json.height ?? 24,
      ...(raw.left !== undefined ? { left: raw.left } : {}),
      ...(raw.top !== undefined ? { top: raw.top } : {}),
    };
  }
}

const entries = Object.entries(data).sort(([a], [b]) => a.localeCompare(b));
const content = [
  '/**',
  ' * 自动生成，请勿手改。',
  ' * 来源：AppIcon/icons.json → pnpm icons:sync（数据取自 api.iconify.design，构建期落盘）',
  ' */',
  "import type { IconifyIcon } from '@iconify/react/offline';",
  '',
  'export const ICON_DATA = {',
  ...entries.map(([name, icon]) => `  ${JSON.stringify(name)}: ${JSON.stringify(icon)},`),
  '} as const satisfies Record<string, IconifyIcon>;',
  '',
  'export type IconName = keyof typeof ICON_DATA;',
  '',
].join('\n');

await fs.writeFile(outFile, content, 'utf8');
console.log(`[icons:sync] ${entries.length} 个图标 → ${path.relative(repoRoot, outFile)}`);
