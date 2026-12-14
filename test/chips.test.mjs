import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeRecording } from '../src/input.mjs';
import { analyzeCookies, isFirstParty } from '../src/chips.mjs';

function entriesOf(list) {
  return normalizeRecording({ entries: list }).entries;
}

function codesOf(entries) {
  return analyzeCookies(entries).map((f) => f.code);
}

test('KP020：Partitioned 缺 Secure —— 整条被拒收，分区键不存在', () => {
  const entries = entriesOf([
    { method: 'GET', url: 'https://h.test/a', response: { status: 200, headers: { 'set-cookie': 'sid=1; Partitioned; Path=/' } }, body: 'A' },
  ]);
  assert.deepEqual(codesOf(entries), ['KP020']);
});

test('KP020 不误报带 Secure 的 Partitioned', () => {
  const entries = entriesOf([
    { method: 'GET', url: 'https://h.test/a', headers: { 'sec-fetch-site': 'cross-site', origin: 'https://o.test' }, response: { status: 200, headers: { 'set-cookie': 'sid=1; Partitioned; Secure; Path=/' } }, body: 'A' },
  ]);
  assert.deepEqual(codesOf(entries), []);
});

test('KP021：同名 cookie 同时有分区与非分区版本 —— 分区白做', () => {
  const entries = entriesOf([
    { method: 'GET', url: 'https://h.test/a', response: { status: 200, headers: { 'set-cookie': 'sid=a; Partitioned; Secure; Path=/' } }, body: 'A' },
    { method: 'GET', url: 'https://h.test/b', response: { status: 200, headers: { 'set-cookie': 'sid=b; Path=/' } }, body: 'B' },
    { method: 'GET', url: 'https://h.test/c', response: { status: 200, headers: { 'set-cookie': 'sid=c; Path=/' } }, body: 'C' },
  ]);
  const findings = analyzeCookies(entries);
  const hit = findings.filter((f) => f.code === 'KP021');
  assert.equal(hit.length, 1);
  // 两个计数必须各自数对：数量不等时，"把 off 也当成 on"之类的错会被这一行抓到。
  assert.match(hit[0].detail, /1 条分区版本、2 条非分区版本/);
});

test('KP022：Partitioned 与 Domain 并存，作用域比分区宽', () => {
  const entries = entriesOf([
    { method: 'GET', url: 'https://h.test/a', headers: { 'sec-fetch-site': 'cross-site', origin: 'https://o.test' }, response: { status: 200, headers: { 'set-cookie': 'sid=1; Partitioned; Secure; Domain=.example.com' } }, body: 'A' },
  ]);
  assert.deepEqual(codesOf(entries), ['KP022']);
});

test('KP023：分区 cookie 全在第一方上下文设置 —— 分区没有实际用途', () => {
  const entries = entriesOf([
    { method: 'GET', url: 'https://app.example.com/a', headers: { 'sec-fetch-site': 'same-origin' }, response: { status: 200, headers: { 'set-cookie': 'sid=1; Partitioned; Secure; Path=/' } }, body: 'A' },
  ]);
  assert.deepEqual(codesOf(entries), ['KP023']);
});

test('KP023 不误报：顶层站点与请求站点不同时不算第一方', () => {
  const entries = entriesOf([
    { method: 'GET', url: 'https://cdn.example.net/a', headers: { 'sec-fetch-site': 'cross-site', origin: 'https://app.example.com' }, response: { status: 200, headers: { 'set-cookie': 'sid=1; Partitioned; Secure; Path=/' } }, body: 'A' },
  ]);
  assert.deepEqual(codesOf(entries), []);
});

test('KP024：跨站上下文里设置 cookie 但没加 Partitioned', () => {
  const entries = entriesOf([
    { method: 'GET', url: 'https://cdn.example.net/p', headers: { 'sec-fetch-site': 'cross-site', origin: 'https://app.example.com' }, response: { status: 200, headers: { 'set-cookie': 'track=1; SameSite=None; Secure; Path=/' } }, body: 'A' },
  ]);
  assert.deepEqual(codesOf(entries), ['KP024']);
});

test('isFirstParty 是三值：顶层站点判不出来时返回 null，不是 false', () => {
  const [known, unknown] = entriesOf([
    { method: 'GET', url: 'https://app.example.com/a', headers: { 'sec-fetch-site': 'same-origin' }, response: { status: 200, headers: {} }, body: 'A' },
    { method: 'GET', url: 'https://app.example.com/a', headers: {}, response: { status: 200, headers: {} }, body: 'A' },
  ]);
  assert.equal(isFirstParty(known), true);
  assert.equal(isFirstParty(unknown), null);
});
