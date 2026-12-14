import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeRecording } from '../src/input.mjs';
import { analyzeGroup, groupByPrimary } from '../src/observe.mjs';

function entriesOf(list) {
  return normalizeRecording({ entries: list }).entries;
}

test('groupByPrimary 只收有响应的条目，并按宽松主键分组', () => {
  const entries = entriesOf([
    { method: 'GET', url: 'https://A.test/x', response: { status: 200, headers: {} }, body: 'A' },
    { method: 'GET', url: 'https://a.test:443/x', response: { status: 200, headers: {} }, body: 'B' },
    { method: 'GET', url: 'https://a.test/y' },
  ]);
  const groups = groupByPrimary(entries, 'loose');
  assert.equal(groups.size, 1);
  assert.equal([...groups.values()][0].length, 2);
});

test('analyzeGroup 报碰撞时给出变化的请求头，且只给一个见证对', () => {
  const entries = entriesOf([
    { method: 'GET', url: 'https://h.test/x', headers: { 'accept-language': 'en' }, response: { status: 200, headers: {} }, body: 'A' },
    { method: 'GET', url: 'https://h.test/x', headers: { 'accept-language': 'zh' }, response: { status: 200, headers: {} }, body: 'B' },
    { method: 'GET', url: 'https://h.test/x', headers: { 'accept-language': 'fr' }, response: { status: 200, headers: {} }, body: 'C' },
  ]);
  const [key, group] = [...groupByPrimary(entries, 'loose')][0];
  const g = analyzeGroup(key, group);
  assert.equal(g.size, 3);
  assert.equal(g.pairs, 3);
  assert.notEqual(g.collision, null);
  assert.deepEqual(g.collision.dims, ['accept-language']);
  assert.equal(g.allSame, false);
});

test('analyzeGroup 在 Vary 覆盖差异时记 covered，并列出起作用的字段', () => {
  const entries = entriesOf([
    { method: 'GET', url: 'https://h.test/x', headers: { 'accept-language': 'en' }, response: { status: 200, headers: { vary: 'accept-language' } }, body: 'A' },
    { method: 'GET', url: 'https://h.test/x', headers: { 'accept-language': 'zh' }, response: { status: 200, headers: { vary: 'accept-language' } }, body: 'B' },
  ]);
  const [key, group] = [...groupByPrimary(entries, 'loose')][0];
  const g = analyzeGroup(key, group);
  assert.equal(g.collision, null);
  assert.deepEqual(g.covered.fields, ['accept-language']);
  assert.deepEqual(g.overKeyed, []);
});

test('analyzeGroup 记下 Vary 声明不一致，即使响应被覆盖也照样记', () => {
  const entries = entriesOf([
    { method: 'GET', url: 'https://h.test/x', headers: { 'accept-language': 'en', 'accept-encoding': 'gzip' }, response: { status: 200, headers: { vary: 'accept-language' } }, body: 'A' },
    { method: 'GET', url: 'https://h.test/x', headers: { 'accept-language': 'zh', 'accept-encoding': 'br' }, response: { status: 200, headers: { vary: 'accept-encoding' } }, body: 'B' },
  ]);
  const [key, group] = [...groupByPrimary(entries, 'loose')][0];
  const g = analyzeGroup(key, group);
  assert.notEqual(g.varyInconsistent, null);
  assert.equal(g.varyInconsistent.va, 'accept-language');
  assert.equal(g.varyInconsistent.vb, 'accept-encoding');
});

test('analyzeGroup 在响应全相同时标 allSame，并指出过细的 Vary 字段', () => {
  const same = entriesOf([
    { method: 'GET', url: 'https://h.test/x', response: { status: 200, headers: { vary: 'accept-language' } }, body: 'A' },
    { method: 'GET', url: 'https://h.test/x', response: { status: 200, headers: { vary: 'accept-language' } }, body: 'A' },
  ]);
  const [k1, g1] = [...groupByPrimary(same, 'loose')][0];
  const a = analyzeGroup(k1, g1);
  assert.equal(a.allSame, true);
  assert.deepEqual(a.overKeyed, ['accept-language']);

  const differ = entriesOf([
    { method: 'GET', url: 'https://h.test/x', headers: { 'accept-language': 'en', 'accept-encoding': 'gzip' }, response: { status: 200, headers: { vary: 'accept-language, accept-encoding' } }, body: 'A' },
    { method: 'GET', url: 'https://h.test/x', headers: { 'accept-language': 'zh', 'accept-encoding': 'gzip' }, response: { status: 200, headers: { vary: 'accept-language, accept-encoding' } }, body: 'B' },
  ]);
  const [k2, g2] = [...groupByPrimary(differ, 'loose')][0];
  const b = analyzeGroup(k2, g2);
  assert.equal(b.allSame, false);
  assert.deepEqual(b.overKeyed, ['accept-encoding']);
});

test('analyzeGroup 单独记下"Cookie 变了响应也变了"的那一对', () => {
  const entries = entriesOf([
    { method: 'GET', url: 'https://h.test/x', headers: { cookie: 'sid=a' }, response: { status: 200, headers: {} }, body: 'A' },
    { method: 'GET', url: 'https://h.test/x', headers: { cookie: 'sid=b' }, response: { status: 200, headers: {} }, body: 'B' },
  ]);
  const [key, group] = [...groupByPrimary(entries, 'loose')][0];
  const g = analyzeGroup(key, group);
  assert.notEqual(g.cookieDiffering, null);
  assert.equal(g.cookieDiffering.a.index, 0);
  assert.equal(g.cookieDiffering.b.index, 1);
});

test('只有一条的组不做任何配对判定', () => {
  const entries = entriesOf([{ method: 'GET', url: 'https://h.test/x', response: { status: 200, headers: {} }, body: 'A' }]);
  const [key, group] = [...groupByPrimary(entries, 'loose')][0];
  const g = analyzeGroup(key, group);
  assert.equal(g.size, 1);
  assert.equal(g.pairs, 0);
  assert.equal(g.collision, null);
  assert.equal(g.covered, null);
  assert.equal(g.allSame, false);
});
