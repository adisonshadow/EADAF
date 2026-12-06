/**
 * 样式文件是副作用导入（import './x.css'），不产出 JS 值。
 * 这里统一声明，避免 tsc 报 TS2882（找不到模块的声明）。
 *
 * 放在 src 之外：.gitignore 把 src 目录下的 *.d.ts 当作 tsc 就地编译产物忽略了。
 */
declare module '*.css';
