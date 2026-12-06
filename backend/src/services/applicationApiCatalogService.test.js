const test = require('node:test');
const assert = require('node:assert/strict');
const { isCollectionPipelineAllowedForApp } = require('./applicationApiCatalogService');

/**
 * 采集管道在文档里的人可见性，必须与运行时 audit 同一口径：
 * - 未开来源限制 → 所有人可见；
 * - 开了 + 白名单命中 → 可见；
 * - 开了 + 白名单为空 → 谁都提交不了，文档也不该列（旧实现这里直接放行）。
 */
test('未开启来源限制：所有应用可见', () => {
  assert.equal(isCollectionPipelineAllowedForApp({ restrictSources: false }, 'app-1'), true);
  assert.equal(isCollectionPipelineAllowedForApp({ restrict_sources: false }, 'app-1'), true);
});

test('开启限制且白名单命中：可见', () => {
  assert.equal(
    isCollectionPipelineAllowedForApp({ restrictSources: true, applicationIds: ['app-1'] }, 'app-1'),
    true,
  );
});

test('开启限制但白名单为空：不可见（与运行时拒绝一致）', () => {
  assert.equal(
    isCollectionPipelineAllowedForApp({ restrictSources: true, applicationIds: [] }, 'app-1'),
    false,
  );
  assert.equal(
    isCollectionPipelineAllowedForApp({ restrictSources: true }, 'app-1'),
    false,
  );
});

test('开启限制但应用不在白名单：不可见', () => {
  assert.equal(
    isCollectionPipelineAllowedForApp({ restrictSources: true, applicationIds: ['app-2'] }, 'app-1'),
    false,
  );
});
