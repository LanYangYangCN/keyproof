import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeRecording } from '../src/input.mjs';
import { parseSetCookie } from '../src/cookie.mjs';
import {
  cacheKeyOf,
  diffDimensions,
  headerValue,
  partitionKeyOf,
  primaryKey,
  redundantVaryFields,
  secondaryKey,
  varyCovers,
} from '../src/keys.mjs';

function entriesOf(list) {
  return normalizeRecording({ entries: list }).entries;
}

function pair(varyText, aHeaders, bHeaders) {
  return entriesOf([
    { method: 'GET', url: 'https://app.example.com/x', headers: aHeaders, response: { status: 200, headers: { vary: varyText } }, body: 'A' },
    { method: 'GET', url: 'https://app.example.com/x', headers: bHeaders, response: { status: 200, headers: { vary: varyText } }, body: 'B' },
  ]);
}

test('主键用 method + 宽松规范化 URL，次键用 Vary 字段的取值', () => {
  const [a] = pair('accept-language', { 'accept-language': 'en' }, { 'accept-language': 'zh' });
  assert.equal(primaryKey(a, 'loose'), 'GET https://app.example.com/x');
  assert.equal(primaryKey(a, 'raw'), 'GET https://app.example.com/x');
  assert.equal(secondaryKey(a), 'accept-language=en');
  assert.equal(cacheKeyOf(a), 'GET https://app.example.com/x|accept-language=en');
});

test('缺失的 Vary 字段与"存在但为空"必须算出不同的次键（RFC 9111 §4.1）', () => {
  const [missing, empty] = pair('accept-language', {}, { 'accept-language': '' });
  assert.equal(headerValue(empty, 'accept-language'), '');
  assert.notEqual(headerValue(missing, 'accept-language'), '');
  assert.notEqual(headerValue(missing, 'accept-language'), headerValue(empty, 'accept-language'));
  assert.notEqual(secondaryKey(missing), secondaryKey(empty));
  // 两个不同变体 —— 所以 Vary 确实把它们分开了。
  assert.equal(varyCovers(missing, empty), true);
});

test('varyCovers：Vary 为空不算覆盖，Vary:* 覆盖一切', () => {
  const [noVaryA, noVaryB] = pair(null, { 'accept-language': 'en' }, { 'accept-language': 'zh' });
  assert.equal(varyCovers(noVaryA, noVaryB), false);

  const [starA, starB] = pair('*', { 'accept-language': 'en' }, { 'accept-language': 'zh' });
  assert.equal(varyCovers(starA, starB), true);
});

test('varyCovers 只看 Vary 列出的字段，不看别的差异', () => {
  const [a, b] = pair('accept-encoding', { 'accept-language': 'en', 'accept-encoding': 'gzip' }, { 'accept-language': 'zh', 'accept-encoding': 'gzip' });
  // accept-language 变了但 Vary 没列它 → 没覆盖。
  assert.equal(varyCovers(a, b), false);
  assert.deepEqual(diffDimensions(a, b), ['accept-language']);
  assert.deepEqual(redundantVaryFields(a, b), ['accept-encoding']);
});

test('partitionKeyOf 是（顶层站点, cookie 的域），缺一边就是 null', () => {
  const [withTop, withoutTop] = entriesOf([
    {
      method: 'GET',
      url: 'https://cdn.example.net/seg',
      headers: { 'sec-fetch-site': 'cross-site', origin: 'https://app.example.com' },
      response: { status: 200, headers: { 'set-cookie': 'seg=1; Partitioned; Secure; Path=/' } },
      body: 'A',
    },
    {
      method: 'GET',
      url: 'https://cdn.example.net/seg',
      headers: {},
      response: { status: 200, headers: { 'set-cookie': 'seg=1; Partitioned; Secure; Path=/' } },
      body: 'A',
    },
  ]);

  const partitioned = parseSetCookie('seg=1; Partitioned; Secure; Path=/');
  const plain = parseSetCookie('seg=1; Secure; Path=/');

  assert.equal(partitionKeyOf(withTop, partitioned), 'example.com|cdn.example.net');
  assert.equal(partitionKeyOf(withTop, plain), null);
  // 顶层站点判不出来 → 分区键算不出来，而不是退回"同站"。
  assert.equal(partitionKeyOf(withoutTop, partitioned), null);
});

test('partitionKeyOf 用 Domain 属性而不是请求主机（分区键的第二个分量是 cookie 的域）', () => {
  const [e] = entriesOf([
    {
      method: 'GET',
      url: 'https://app.example.com/a',
      headers: { 'sec-fetch-site': 'cross-site', origin: 'https://other.test' },
      response: { status: 200, headers: { 'set-cookie': 'sid=1; Partitioned; Secure; Domain=.example.com' } },
      body: 'A',
    },
  ]);
  const c = parseSetCookie('sid=1; Partitioned; Secure; Domain=.example.com');
  assert.equal(partitionKeyOf(e, c), 'other.test|example.com');
});
