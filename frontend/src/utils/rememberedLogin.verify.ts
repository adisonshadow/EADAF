/**
 * 「记住登录名」cookie 回归自检（node --import tsx src/utils/rememberedLogin.verify.ts）
 *
 * 锁住三件容易改坏的事：
 *   1. 只记用户名——cookie 里不允许出现密码 / token；
 *   2. 值必须编码，中文、空格、分号不能把 cookie 拼坏；
 *   3. 取消勾选要真的清掉，而不是留一个空值继续占位。
 */
import assert from 'node:assert/strict';

class CookieJar {
  private map = new Map<string, string>();

  /** 最近一次写入的原始 Set 串，用来断言属性（Max-Age / Path / SameSite / Secure）。 */
  lastSet = '';

  get cookie(): string {
    return [...this.map.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  set cookie(raw: string) {
    this.lastSet = String(raw);
    const [pair, ...attrs] = this.lastSet.split(';').map((part) => part.trim());
    const eq = pair.indexOf('=');
    const name = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    const maxAge = attrs.find((attr) => attr.toLowerCase().startsWith('max-age='));
    if (maxAge && Number(maxAge.split('=')[1]) <= 0) {
      this.map.delete(name);
      return;
    }
    this.map.set(name, value);
  }

  raw(name: string): string {
    return this.map.get(name) ?? '';
  }

  size(): number {
    return this.map.size;
  }
}

const jar = new CookieJar();
const fakeWindow = { location: { protocol: 'http:' } };
(globalThis as unknown as { document: unknown }).document = {
  get cookie() {
    return jar.cookie;
  },
  set cookie(value: string) {
    jar.cookie = value;
  },
};
(globalThis as unknown as { window: unknown }).window = fakeWindow;

const { REMEMBERED_USERNAME_COOKIE, clearRememberedUsername, readRememberedUsername, saveRememberedUsername } =
  await import('./rememberedLogin');

// 1. 默认没有
assert.equal(readRememberedUsername(), '');

// 2. 写入后能读回，cookie 属性齐全（http 下不加 Secure，否则内网读不到）
saveRememberedUsername('admin');
assert.equal(readRememberedUsername(), 'admin');
assert.equal(jar.raw(REMEMBERED_USERNAME_COOKIE), 'admin');
assert.equal(jar.size(), 1, '只允许存在一个「记住登录名」cookie');
assert.match(jar.lastSet, /Max-Age=2592000/);
assert.match(jar.lastSet, /Path=\//);
assert.match(jar.lastSet, /SameSite=Lax/);
assert.ok(!jar.lastSet.includes('Secure'), 'http 下不能加 Secure');

// 3. 特殊字符要编码，不能把 cookie 拼坏
saveRememberedUsername('张三 01;token=abc');
assert.equal(readRememberedUsername(), '张三 01;token=abc');
const encoded = jar.raw(REMEMBERED_USERNAME_COOKIE);
assert.ok(!encoded.includes(';'), '分号必须被编码');
assert.equal(jar.cookie.split('; ').length, 1, '值里的分号不能变成新的 cookie 片段');

// 4. 前后空格会被裁掉；空串等同于清除
saveRememberedUsername('  admin  ');
assert.equal(readRememberedUsername(), 'admin');
saveRememberedUsername('');
assert.equal(readRememberedUsername(), '');

// 5. 显式清除
saveRememberedUsername('admin');
clearRememberedUsername();
assert.equal(readRememberedUsername(), '');
assert.match(jar.lastSet, /Max-Age=0/);

// 6. 坏编码不抛异常，按「没记住」处理
jar.cookie = `${REMEMBERED_USERNAME_COOKIE}=%E4%`;
assert.equal(readRememberedUsername(), '');

// 7. https 下补 Secure
fakeWindow.location.protocol = 'https:';
saveRememberedUsername('secure-user');
assert.match(jar.lastSet, /; Secure/);
assert.equal(readRememberedUsername(), 'secure-user');
fakeWindow.location.protocol = 'http:';

// 8. 只记用户名：不要把密码写进任何 cookie
saveRememberedUsername('admin');
assert.ok(!jar.cookie.includes('123456'), 'cookie 里不允许出现密码');
assert.equal(jar.size(), 1);

process.stdout.write('✅ 记住登录名 cookie 自检通过\n');
