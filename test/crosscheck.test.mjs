import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeRecording } from '../src/input.mjs';
import { altPrimaryKey, altSecondaryKey } from '../src/altkey.mjs';
import { crosscheckPrimary } from '../src/crosscheck.mjs';
import { primaryKey } from '../src/keys.mjs';

function entriesOf(list) {
  return normalizeRecording({ entries: list }).entries;
}

const one = (url, headers = {}) =>
  entriesOf([{ method: 'GET', url, headers, response: { status: 200, headers: {} }, body: 'A' }])[0];

test('互证一致的 URL 不产生任何 mismatch', () => {
  const urls = [
    'https://app.example.com/a',
    'https://APP.Example.COM:443/a',
    'https://app.example.com/a/./b/../c',
    'https://app.example.com/a%2fb',
    'https://app.example.com/a?x=1&y=2',
    'https://app.example.com/report/',
  ];
  for (const url of urls) {
    const e = one(url);
    assert.equal(primaryKey(e, 'loose'), altPrimaryKey(e), `两套实现应当一致：${url}`);
  }
  assert.deepEqual(crosscheckPrimary(entriesOf(urls.map((url) => ({ method: 'GET', url, response: { status: 200, headers: {} }, body: 'A' })))), []);
});

test('裸空格 URL 两套实现必然不一致 —— 这是真信号，不是噪声', () => {
  const e = one('https://app.example.com/a b');
  assert.equal(primaryKey(e, 'loose'), 'GET https://app.example.com/a b');
  assert.equal(altPrimaryKey(e), 'GET https://app.example.com/a%20b');

  const mismatches = crosscheckPrimary([e]);
  assert.equal(mismatches.length, 1);
  assert.equal(mismatches[0].entry, 0);
  assert.match(mismatches[0].main, /a b$/);
  assert.match(mismatches[0].alt, /a%20b$/);
});

test('互证范围只有主键：次键两边用同一份语义约定，不参与 KP043', () => {
  const e = one('https://app.example.com/a', { 'accept-language': 'en' });
  // 次键独立重算确实存在，但它不是"两套机制"，所以即便它和主键一起被改动，
  // crosscheckPrimary 也只盯主键。
  assert.equal(altSecondaryKey(e), '');
  assert.deepEqual(crosscheckPrimary([e]), []);
});

test('%zz 这种非法转义 WHATWG 也照收，两套实现仍一致（非法性由 KP007 说）', () => {
  const e = one('https://app.example.com/a%zz');
  assert.equal(altPrimaryKey(e), 'GET https://app.example.com/a%zz');
  assert.deepEqual(crosscheckPrimary([e]), []);
});
