const test = require('node:test');
const assert = require('node:assert/strict');

const { deriveDashboardGroup, deriveScopePrefix, matchesScopePrefix } = require('./metricCodeUtils');

test('scope 前缀只取第一段', () => {
  assert.equal(deriveScopePrefix('NailiPCS:analytics:oee'), 'NailiPCS');
  assert.equal(deriveScopePrefix('sales'), 'sales');
  assert.equal(deriveScopePrefix(''), '');
});

test('看板分组去掉最后一段指标名', () => {
  assert.equal(deriveDashboardGroup('sales:order:total_count'), 'sales:order');
  assert.equal(deriveDashboardGroup('sales'), 'sales');
});

test('scope 命中自身与下级 code', () => {
  assert.equal(matchesScopePrefix('NailiPCS:analytics:oee', 'NailiPCS:analytics'), true);
  assert.equal(matchesScopePrefix('NailiPCS:analytics', 'NailiPCS:analytics'), true);
  assert.equal(matchesScopePrefix('NailiPCS:analytics:oee', 'NailiPCS'), true);
});

test('按冒号分段，不把同前缀的兄弟 Scope 算进来', () => {
  assert.equal(matchesScopePrefix('NailiPCS:analyticsX:oee', 'NailiPCS:analytics'), false);
  assert.equal(matchesScopePrefix('NailiPCSX:analytics:oee', 'NailiPCS'), false);
  assert.equal(matchesScopePrefix('NailiPCS', 'NailiPCS:analytics'), false);
});

test('空 scope 不过滤；空 code 不命中任何 scope', () => {
  assert.equal(matchesScopePrefix('NailiPCS:analytics:oee', ''), true);
  assert.equal(matchesScopePrefix('', 'NailiPCS'), false);
  assert.equal(matchesScopePrefix(undefined, 'NailiPCS'), false);
  assert.equal(matchesScopePrefix(null, 'NailiPCS'), false);
});
