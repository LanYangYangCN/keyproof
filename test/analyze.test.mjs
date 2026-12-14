import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeRecording } from '../src/input.mjs';
import { analyze } from '../src/analyze.mjs';
import { sortFindings } from '../src/rules.mjs';

function run(list, opts) {
  return analyze(normalizeRecording({ entries: list }), opts);
}

const codes = (result) => result.findings.map((f) => f.code);

test('键碰撞 → 缓存键被证伪，退出码落在 error', () => {
  const r = run([
    { method: 'GET', url: 'https://h.test/x', headers: { 'accept-language': 'en' }, response: { status: 200, headers: {} }, body: 'A' },
    { method: 'GET', url: 'https://h.test/x', headers: { 'accept-language': 'zh' }, response: { status: 200, headers: {} }, body: 'B' },
  ]);
  assert.equal(r.stats.keySoundness, 'refuted');
  assert.deepEqual(codes(r), ['KP001']);
});

test('差异被 Vary 覆盖 → 未观测到反例（proven），但不是"干净"', () => {
  const r = run([
    { method: 'GET', url: 'https://h.test/x', headers: { 'accept-language': 'en' }, response: { status: 200, headers: { vary: 'accept-language' } }, body: 'A' },
    { method: 'GET', url: 'https://h.test/x', headers: { 'accept-language': 'zh' }, response: { status: 200, headers: { vary: 'accept-language' } }, body: 'B' },
  ]);
  assert.equal(r.stats.keySoundness, 'proven');
  assert.deepEqual(codes(r), []);
});

test('响应全部相同 → unknown，不是 proven（没有变化可归因）', () => {
  const r = run([
    { method: 'GET', url: 'https://h.test/x', response: { status: 200, headers: {} }, body: 'A' },
    { method: 'GET', url: 'https://h.test/x', response: { status: 200, headers: {} }, body: 'A' },
  ]);
  assert.equal(r.stats.keySoundness, 'unknown');
  assert.match(r.stats.keySoundnessReason, /没有变化可归因/);
  assert.deepEqual(codes(r), ['KP008']);
});

test('只有一条记录 → unknown + KP041，且理由说的是"没有可比较的对象"', () => {
  const r = run([{ method: 'GET', url: 'https://h.test/x', response: { status: 200, headers: {} }, body: 'A' }]);
  assert.equal(r.stats.keySoundness, 'unknown');
  assert.deepEqual(codes(r), ['KP041']);
  assert.match(r.findings[0].detail, /只有 1 条有响应的记录/);
});

test('Vary 声明不一致时键本身在漂，不能说"未观测到反例"', () => {
  const r = run([
    { method: 'GET', url: 'https://h.test/x', headers: { 'accept-language': 'en', 'accept-encoding': 'gzip' }, response: { status: 200, headers: { vary: 'accept-language' } }, body: 'A' },
    { method: 'GET', url: 'https://h.test/x', headers: { 'accept-language': 'zh', 'accept-encoding': 'br' }, response: { status: 200, headers: { vary: 'accept-encoding' } }, body: 'B' },
  ]);
  assert.equal(r.stats.keySoundness, 'unknown');
  assert.match(r.stats.keySoundnessReason, /Vary 声明不一致/);
});

test('缺响应 → KP042，且整体弃权（不是"没问题"）', () => {
  const r = run([
    { method: 'GET', url: 'https://h.test/lost' },
    { method: 'GET', url: 'https://h.test/b', headers: { 'accept-language': 'en' }, response: { status: 200, headers: { vary: 'accept-language' } }, body: 'B' },
    { method: 'GET', url: 'https://h.test/b', headers: { 'accept-language': 'zh' }, response: { status: 200, headers: { vary: 'accept-language' } }, body: 'C' },
  ]);
  assert.deepEqual(codes(r), ['KP042']);
  assert.equal(r.stats.respondedCount, 2);
});

test('两套主键实现不一致 → KP043 且 keySoundness 为 unknown', () => {
  const r = run([
    { method: 'GET', url: 'https://h.test/a b', response: { status: 200, headers: {} }, body: 'A' },
    { method: 'GET', url: 'https://h.test/a b', response: { status: 200, headers: {} }, body: 'A' },
  ]);
  assert.ok(codes(r).includes('KP043'));
  assert.equal(r.stats.keySoundness, 'unknown');
  assert.match(r.stats.keySoundnessReason, /两套主键实现/);
});

test('只有 Cookie 不同的碰撞由 KP031 说明，KP001 让位（同一对不报两条）', () => {
  const r = run([
    { method: 'GET', url: 'https://h.test/me', headers: { cookie: 'sid=a' }, response: { status: 200, headers: { 'cache-control': 's-maxage=60' } }, body: 'A' },
    { method: 'GET', url: 'https://h.test/me', headers: { cookie: 'sid=b' }, response: { status: 200, headers: { 'cache-control': 's-maxage=60' } }, body: 'B' },
  ]);
  assert.deepEqual(codes(r), ['KP031']);
  assert.equal(r.stats.keySoundness, 'refuted');
});

test('Cookie 碰撞但响应不可共享缓存时，KP031 不成立，仍报 KP001', () => {
  const r = run([
    { method: 'GET', url: 'https://h.test/me', headers: { cookie: 'sid=a' }, response: { status: 200, headers: { 'cache-control': 'private' } }, body: 'A' },
    { method: 'GET', url: 'https://h.test/me', headers: { cookie: 'sid=b' }, response: { status: 200, headers: { 'cache-control': 'private' } }, body: 'B' },
  ]);
  assert.deepEqual(codes(r), ['KP001']);
});

test('分区键四值：none / proven / refuted / unknown 互不折叠', () => {
  const none = run([{ method: 'GET', url: 'https://h.test/a', response: { status: 200, headers: {} }, body: 'A' }]);
  assert.equal(none.stats.partitionSoundness, 'none');

  const refuted = run([
    { method: 'GET', url: 'https://h.test/a', response: { status: 200, headers: { 'set-cookie': 'sid=1; Partitioned; Path=/' } }, body: 'A' },
  ]);
  assert.equal(refuted.stats.partitionSoundness, 'refuted');

  const unknown = run([
    { method: 'GET', url: 'https://h.test/a', response: { status: 200, headers: { 'set-cookie': 'sid=1; Partitioned; Secure; Path=/' } }, body: 'A' },
  ]);
  assert.equal(unknown.stats.partitionSoundness, 'unknown');

  const proven = run([
    { method: 'GET', url: 'https://h.test/a', headers: { 'sec-fetch-site': 'cross-site', origin: 'https://o.test' }, response: { status: 200, headers: { 'set-cookie': 'sid=1; Partitioned; Secure; Path=/' } }, body: 'A' },
  ]);
  assert.equal(proven.stats.partitionSoundness, 'proven');
});

test('KP005 出现时不再说"整体不可判"（两句话不能互相否定）', () => {
  const r = run([
    { method: 'GET', url: 'https://h.test/a%2Fb', response: { status: 200, headers: {} }, body: 'A' },
    { method: 'GET', url: 'https://h.test/a/b', response: { status: 200, headers: {} }, body: 'B' },
  ]);
  assert.deepEqual(codes(r), ['KP005']);
  assert.equal(r.stats.keySoundness, 'refuted');
});

test('排序：先按位置，再按严重度，全局问题排最后', () => {
  const sorted = sortFindings([
    { code: 'KP041', severity: 'info', entry: undefined },
    { code: 'KP003', severity: 'error', entry: 2 },
    { code: 'KP004', severity: 'warning', entry: 0 },
    { code: 'KP009', severity: 'error', entry: 0 },
  ]);
  assert.deepEqual(
    sorted.map((f) => f.code),
    ['KP009', 'KP004', 'KP003', 'KP041'],
  );
});

test('--level=raw 时大小写不同的主机名不再合并，各自成组', () => {
  const list = [
    { method: 'GET', url: 'https://A.test/x', response: { status: 200, headers: {} }, body: 'A' },
    { method: 'GET', url: 'https://a.test/x', response: { status: 200, headers: {} }, body: 'B' },
  ];
  assert.equal(run(list, { level: 'loose' }).stats.groupCount, 1);
  assert.equal(run(list, { level: 'raw' }).stats.groupCount, 2);
});
