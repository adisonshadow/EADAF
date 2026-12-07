const test = require('node:test');
const assert = require('node:assert/strict');
const postgresql = require('./postgresql');
const mysql = require('./mysql');

const entity = {
  code: 'NLAPP:trade:Order',
  tableName: 'NLAPP_trade_Order',
  fields: [
    { fieldKey: 'id' },
    { fieldKey: 'order_no' },
    { fieldKey: 'user_id' },
    { fieldKey: 'placed_at' },
  ],
  layout: {
    indexes: [
      { id: 'a', name: 'uk_nlapp_trade_order_order_no', fields: ['order_no'], unique: true, type: 'btree' },
      { id: 'b', name: 'idx_nlapp_trade_order_user', fields: ['user_id'], type: 'btree' },
      { id: 'c', name: 'idx_nlapp_trade_order_order_user', fields: ['order_no', 'user_id'] },
      { id: 'd', name: 'idx_missing_field', fields: ['not_a_field'] },
      { id: 'e', name: 'idx_empty_fields', fields: [] },
      { id: 'f', name: 'idx_nlapp_trade_order_user', fields: ['placed_at'] },
    ],
  },
};

test('postgresql: 从 layout.indexes 生成幂等索引 DDL', () => {
  const statements = postgresql.generateIndexDDL(entity, 'bizdata_mat');
  assert.equal(statements.length, 3);
  assert.match(
    statements[0],
    /^CREATE UNIQUE INDEX IF NOT EXISTS "uk_nlapp_trade_order_order_no" ON "bizdata_mat"."NLAPP_trade_Order" USING btree \("order_no"\);$/,
  );
  assert.match(statements[1], /^CREATE INDEX IF NOT EXISTS "idx_nlapp_trade_order_user"/);
  assert.match(statements[2], /USING btree \("order_no", "user_id"\);/);
  // 字段不存在的索引、空字段索引、重名索引都被跳过
  assert.ok(!statements.some((sql) => sql.includes('not_a_field')));
  assert.ok(!statements.some((sql) => sql.includes('idx_empty_fields')));
});

test('postgresql: 未知索引类型回落到 btree，索引名按标识符上限截断', () => {
  const longName = `idx_${'x'.repeat(80)}`;
  const statements = postgresql.generateIndexDDL({
    ...entity,
    layout: {
      indexes: [
        { name: 'idx_gin_like', fields: ['order_no'], type: 'gin' },
        { name: 'idx_weird_type', fields: ['order_no'], type: 'zzz' },
        { name: longName, fields: ['user_id'] },
      ],
    },
  }, 'bizdata_mat');
  assert.match(statements[0], /USING gin /);
  assert.match(statements[1], /USING btree /);
  const truncated = statements[2].match(/INDEX IF NOT EXISTS "([^"]+)"/)[1];
  assert.equal(truncated.length, 63);
});

test('postgresql: buildPreviewSql 同时包含建表、补列与索引', () => {
  const sql = postgresql.buildPreviewSql([entity], 'bizdata_mat');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS "bizdata_mat"."NLAPP_trade_Order"/);
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS "uk_nlapp_trade_order_order_no"/);
});

test('mysql: 索引 DDL 不带 IF NOT EXISTS（执行层忽略 1061），使用反引号', () => {
  const statements = mysql.generateIndexDDL(entity, 'bizdata_mat');
  assert.equal(statements.length, 3);
  assert.match(
    statements[0],
    /^CREATE UNIQUE INDEX `uk_nlapp_trade_order_order_no` ON `bizdata_mat`.`NLAPP_trade_Order` \(`order_no`\);$/,
  );
  assert.ok(!statements.some((sql) => sql.includes('IF NOT EXISTS')));
  assert.ok(statements.every((sql) => !sql.includes('not_a_field')));

  const sql = mysql.buildPreviewSql([entity], 'bizdata_mat');
  assert.match(sql, /CREATE DATABASE IF NOT EXISTS `bizdata_mat`;/);
  assert.match(sql, /CREATE INDEX `idx_nlapp_trade_order_user` ON `bizdata_mat`.`NLAPP_trade_Order` \(`user_id`\);/);
});

test('没有 layout.indexes 时不生成任何索引 DDL', () => {
  const bare = { code: 'app:Thing', fields: [{ fieldKey: 'id' }] };
  assert.deepEqual(postgresql.generateIndexDDL(bare, 's'), []);
  assert.deepEqual(mysql.generateIndexDDL(bare, 's'), []);
});
