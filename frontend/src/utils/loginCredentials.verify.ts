/**
 * 登录凭据裁剪自检（node --import tsx src/utils/loginCredentials.verify.ts）
 *
 * 锁住登录页最容易回归的三件事：
 *   1. 粘贴带来的首尾空白（普通空格 / 换行 / 全角空格 / 不换行空格 / 零宽字符）必须裁掉；
 *   2. 用户名、密码**中间**的空格不能被误伤，密码大小写等其它字符原样保留；
 *   3. 只裁这两个字段，application_id / captcha_data 等必须原样传给后端。
 */
import assert from 'node:assert/strict';

const { trimLoginCredentials, trimLoginField } = await import(
  './loginCredentials'
);

// 1. 首尾空白：从聊天 / Excel / 网页粘进来的各种"看不见的字符"
assert.equal(trimLoginField('  admin  '), 'admin');
assert.equal(trimLoginField('\tadmin\n'), 'admin');
assert.equal(trimLoginField('\r\nadmin\r\n'), 'admin');
assert.equal(
  trimLoginField('\u3000admin\u3000'),
  'admin',
  '全角空格（中文输入法）必须裁掉',
);
assert.equal(
  trimLoginField('admin\u00A0'),
  'admin',
  '不换行空格（网页复制）必须裁掉',
);
assert.equal(trimLoginField('\u200Badmin\u200D'), 'admin', '零宽字符必须去掉');
assert.equal(trimLoginField('\uFEFFadmin'), 'admin', 'BOM 必须去掉');
assert.equal(
  trimLoginField('ad\u200Bmin'),
  'admin',
  '夹在中间的零宽字符也要去掉',
);

// 2. 中间空格与其它字符不误伤（只动首尾）
assert.equal(trimLoginField('zhang san'), 'zhang san');
assert.equal(trimLoginField('  zhang san  '), 'zhang san');
assert.equal(trimLoginField('  p@ss Word  '), 'p@ss Word', '密码不能改大小写');
assert.equal(trimLoginField('p@ss word'), 'p@ss word');

// 3. 非字符串按空串处理，不抛异常（交给必填校验报错）
for (const value of [undefined, null, 0, 123, true, {}, [], Symbol('x')]) {
  assert.equal(trimLoginField(value), '');
}
assert.equal(trimLoginField(''), '');
assert.equal(trimLoginField('   '), '');

// 4. 两个字段都裁，其它键原样带过去，且不修改入参
const original = {
  username: '  admin ',
  password: ' 123456 ',
  application_id: 'app-1',
  login_app_id: 'app-2',
  sid: 'sid-1',
  captcha_data: { captcha_id: 'cap-1' },
  dev: true,
};
const trimmed = trimLoginCredentials(original);
assert.equal(trimmed.username, 'admin');
assert.equal(trimmed.password, '123456');
assert.equal(trimmed.application_id, 'app-1');
assert.equal(trimmed.login_app_id, 'app-2');
assert.equal(trimmed.sid, 'sid-1');
assert.deepEqual(trimmed.captcha_data, { captcha_id: 'cap-1' });
assert.equal(trimmed.dev, true);
assert.equal(original.username, '  admin ', '不能就地修改表单值');
assert.equal(original.password, ' 123456 ');

// 5. 只剩空白裁完是空串（登录页会由必填校验拦下，而不是把一串空白发给后端）
assert.equal(
  trimLoginCredentials({ username: '   ', password: '123456' }).username,
  '',
);
assert.equal(
  trimLoginCredentials({ username: 'admin', password: '   ' }).password,
  '',
);

// 6. 密码单独再锁一遍（明确要求「密码也要裁」）：
//    粘贴带进来的换行 / 全角空格 / 不换行空格都要去掉，中间的字符一个不动。
assert.equal(
  trimLoginCredentials({ username: 'admin', password: ' 123456\n' }).password,
  '123456',
);
assert.equal(
  trimLoginCredentials({ username: 'admin', password: '\u3000abc\u3000' })
    .password,
  'abc',
);
assert.equal(
  trimLoginCredentials({ username: 'admin', password: 'abc\u00A0' }).password,
  'abc',
);
// 只裁首尾：密码中间的空格、符号、大小写必须原样保留
assert.equal(
  trimLoginCredentials({ username: 'admin', password: ' a b C! ' }).password,
  'a b C!',
);

process.stdout.write('✅ 登录凭据裁剪自检通过\n');
