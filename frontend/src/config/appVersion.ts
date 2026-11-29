/**
 * 前端展示用的版本号。
 *
 * 来源是**仓库根** `package.json` 的 `version`，由 `vite.config.ts` 在构建时通过
 * `define` 注入常量 `__EADAF_VERSION__`。这样：
 * - 页面上看到的版本就是构建出这份 dist 的源码版本，现场排查不用再问镜像 tag；
 * - 不额外请求接口，也不读 `frontend/package.json`（那是前端包自己的版本，与平台版本无关）。
 *
 * 注意：改了根 `package.json` 的版本要**重新构建**前端才会生效。
 */
export const APP_VERSION: string = typeof __EADAF_VERSION__ === 'string' ? __EADAF_VERSION__ : '';

/** 带 `v` 前缀的展示文案；拿不到版本时返回空串，调用方不要渲染。 */
export const APP_VERSION_LABEL: string = APP_VERSION ? `v${APP_VERSION}` : '';
