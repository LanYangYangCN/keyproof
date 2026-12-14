import test from 'node:test';
import assert from 'node:assert/strict';

import {
  canonicalHost,
  classify,
  decodePercent,
  hasBadPercent,
  keyOf,
  normalizePercent,
  queryPairs,
  querySameSetDifferentOrder,
  removeDotSegments,
  splitUrl,
} from '../src/url.mjs';

test('removeDotSegments 按 RFC 3986 §5.2.4 消解，越界时不产生负索引', () => {
  assert.equal(removeDotSegments('/a/b/../c'), '/a/c');
  assert.equal(removeDotSegments('/a/./b'), '/a/b');
  assert.equal(removeDotSegments('/a/b/../../c'), '/c');
  assert.equal(removeDotSegments('/a/../../b'), '/b');
  assert.equal(removeDotSegments(''), '/');
  assert.equal(removeDotSegments('/'), '/');
});

test('normalizePercent 只把十六进制改大写，不动非法序列', () => {
  assert.equal(normalizePercent('/a%2f%2Fb'), '/a%2F%2Fb');
  assert.equal(normalizePercent('/a%zzb'), '/a%zzb');
});

test('hasBadPercent 只在 % 后面不是两位十六进制时为真', () => {
  assert.equal(hasBadPercent('/a%zz'), true);
  assert.equal(hasBadPercent('/100%'), true);
  assert.equal(hasBadPercent('/a%2F'), false);
  assert.equal(hasBadPercent('/a'), false);
});

test('decodePercent 解码合法序列，非法序列原样留下而不是抛错', () => {
  assert.equal(decodePercent('/a%2Fb'), '/a/b');
  assert.equal(decodePercent('/a%zzb'), '/a%zzb');
  assert.equal(decodePercent('/a%2'), '/a%2');
});

test('splitUrl 处理 userinfo、IPv6、默认端口与空 path', () => {
  const plain = splitUrl('https://app.example.com/a?b=1#frag');
  assert.equal(plain.scheme, 'https');
  assert.equal(plain.host, 'app.example.com');
  assert.equal(plain.port, null);
  assert.equal(plain.path, '/a');
  assert.equal(plain.query, 'b=1');

  const withUser = splitUrl('https://user:pass@host.test:8443/x');
  assert.equal(withUser.host, 'host.test');
  assert.equal(withUser.port, '8443');

  const v6 = splitUrl('https://[::1]:8080/x');
  assert.equal(v6.host, '[::1]');
  assert.equal(v6.port, '8080');

  assert.equal(splitUrl('https://host.test').path, '/');
  assert.equal(splitUrl('not-a-url'), null);
  assert.equal(splitUrl('https://'), null);
});

test('canonicalHost 去尾点、去方括号、转小写', () => {
  assert.equal(canonicalHost('APP.Example.COM.'), 'app.example.com');
  assert.equal(canonicalHost('[::1]'), '::1');
  assert.equal(canonicalHost(''), '');
});

test('三级键：raw 原样，loose 做确定等价合并，decoded 做危险合并', () => {
  const u = splitUrl('https://APP.Example.COM:443/a/./b%2fc?q=%2f');
  assert.equal(keyOf(u, 'raw'), 'https://APP.Example.COM:443/a/./b%2fc?q=%2f');
  assert.equal(keyOf(u, 'loose'), 'https://app.example.com/a/b%2Fc?q=%2F');
  assert.equal(keyOf(u, 'decoded'), 'https://app.example.com/a/b/c?q=/');
  assert.equal(keyOf(null, 'loose'), null);
});

test('classify 把两个 URL 的关系分成七类，顺序不能乱', () => {
  const at = (s) => splitUrl(s);
  assert.equal(classify(at('https://a.test/x'), at('https://a.test/x')), 'identical');
  assert.equal(classify(at('https://A.test:443/x'), at('https://a.test/x')), 'equivalent');
  assert.equal(classify(at('https://a.test/x%2Fy'), at('https://a.test/x/y')), 'decoded-equal');
  assert.equal(classify(at('https://a.test/x?a=1&b=2'), at('https://a.test/x?b=2&a=1')), 'query-order-differs');
  assert.equal(classify(at('https://a.test/x'), at('https://a.test/x/')), 'trailing-slash-differs');
  assert.equal(classify(at('https://a.test/X'), at('https://a.test/x')), 'path-case-differs');
  assert.equal(classify(at('https://a.test/x'), at('https://a.test/y')), 'different');
  assert.equal(classify(null, at('https://a.test/x')), 'unparsable');
});

test('queryPairs 保留空值，querySameSetDifferentOrder 只在多重集相同且顺序不同时为真', () => {
  assert.deepEqual(queryPairs('a=1&b=&c'), [['a', '1'], ['b', ''], ['c', '']]);
  // 参数是 URL 对象，不是 query 字符串 —— 这个签名错过一次，所以测试按对象传。
  const order = (s) => splitUrl(s);
  assert.equal(querySameSetDifferentOrder(order('https://h.test/x?a=1&b=2'), order('https://h.test/x?b=2&a=1')), true);
  assert.equal(querySameSetDifferentOrder(order('https://h.test/x?a=1&b=2'), order('https://h.test/x?a=1&b=2')), false);
  assert.equal(querySameSetDifferentOrder(order('https://h.test/x?a=1'), order('https://h.test/x?a=1&a=1')), false);
});
