import test from 'node:test';
import assert from 'node:assert/strict';

import { cacheability, contradictions, parseCacheControl, parseVary } from '../src/vary.mjs';

test('parseVary 把 star、字段、问题分开，问题不吞掉字段', () => {
  assert.deepEqual(parseVary(null).fields, []);
  assert.equal(parseVary(null).star, false);

  const star = parseVary('*');
  assert.equal(star.star, true);
  assert.deepEqual(star.fields, []);

  const messy = parseVary('Accept-Language, accept-language, , accept-encoding');
  assert.deepEqual(messy.fields, ['accept-language', 'accept-encoding']);
  const codes = messy.problems.map((p) => p.code).sort();
  assert.deepEqual(codes, ['duplicate', 'empty-item', 'not-lowercase']);
});

test('parseVary 拒绝不是 token 的字段名，而不是硬塞进 fields', () => {
  const v = parseVary('accept language');
  assert.deepEqual(v.fields, []);
  assert.deepEqual(v.problems.map((p) => p.code), ['not-a-token']);
});

test('parseCacheControl 不切引号内的逗号，并记录非法数字', () => {
  const cc = parseCacheControl('private="Set-Cookie, X-Trace", max-age=60');
  assert.equal(cc.private, true);
  assert.deepEqual(cc.privateFields, ['set-cookie', 'x-trace']);
  assert.equal(cc.maxAge, 60);

  const bad = parseCacheControl('max-age=abc, s-maxage=-1');
  assert.equal(bad.maxAge, null);
  assert.equal(bad.sMaxAge, null);
  assert.equal(bad.invalid.length, 2);
});

test('cacheability 的分支顺序：no-store 与 Vary:* 都压过 s-maxage', () => {
  const none = parseVary(null);
  assert.equal(cacheability(parseCacheControl('no-store, s-maxage=60'), none, 200).kind, 'uncacheable');
  assert.equal(cacheability(parseCacheControl('s-maxage=60'), parseVary('*'), 200).kind, 'uncacheable');
  assert.equal(cacheability(parseCacheControl('private, s-maxage=60'), none, 200).kind, 'private');
  assert.equal(cacheability(parseCacheControl('s-maxage=60'), none, 200).kind, 'shared');
  assert.equal(cacheability(parseCacheControl('public'), none, 200).kind, 'shared');
  assert.equal(cacheability(parseCacheControl('max-age=60'), none, 200).kind, 'unknown');
  assert.equal(cacheability(parseCacheControl(''), none, 200).kind, 'unknown');
  assert.equal(cacheability(parseCacheControl('s-maxage=60'), none, 206).kind, 'unknown');
  assert.equal(cacheability(parseCacheControl('s-maxage=60'), none, 304).kind, 'unknown');
});

test('contradictions 抓的是同一份 Cache-Control 里两句话互相否定', () => {
  const codes = (ccText, varyText = null) =>
    contradictions(parseCacheControl(ccText), parseVary(varyText)).map((c) => c.code);

  assert.deepEqual(codes('no-store, public'), ['no-store-and-public']);
  assert.deepEqual(codes('no-store, s-maxage=60'), ['no-store-and-s-maxage']);
  assert.deepEqual(codes('private, public'), ['private-and-public']);
  assert.deepEqual(codes('private, s-maxage=60'), ['private-and-s-maxage']);
  assert.deepEqual(codes('max-age=60', '*'), ['vary-star-and-max-age']);
  assert.deepEqual(codes('s-maxage=60'), []);
});
