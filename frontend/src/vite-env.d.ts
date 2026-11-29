/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly DEV: boolean;
  readonly PROD: boolean;
  readonly MODE: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare namespace NodeJS {
  interface ProcessEnv {
    readonly NODE_ENV: 'development' | 'production' | 'test';
    readonly APP_API_BASE_URL?: string;
    readonly APP_SYSTEM_STORAGE_BUCKET_CODE?: string;
    readonly AI_TOOL_LOG_ENABLED?: string;
    readonly AI_TOOL_LOG_ENDPOINT?: string;
  }
}

declare const process: {
  env: NodeJS.ProcessEnv;
};

/** 构建时注入：仓库根 package.json 的 version（见 vite.config.ts 的 define、src/config/appVersion.ts） */
declare const __EADAF_VERSION__: string;

declare module '*.json' {
  const value: Record<string, unknown>;
  export default value;
}

declare module '*.module.scss' {
  const classes: { readonly [key: string]: string };
  export default classes;
}
