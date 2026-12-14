import test from 'node:test';
import assert from 'node:assert/strict';

import { isIpHost, siteOf, topLevelSiteOf } from '../src/site.mjs';

test('siteOf 取 eTLD+1，命中多标签后缀时多取一段', () => {
  assert.equal(siteOf('app.example.com'), 'example.com');
  assert.equal(siteOf('a.b.c.example.com'), 'example.com');
  assert.equal(siteOf('example.com'), 'example.com');
  assert.equal(siteOf('localhost'), 'localhost');
  assert.equal(siteOf('shop.example.co.uk'), 'example.co.uk');
  assert.equal(siteOf('x.github.io'), 'x.github.io');
  assert.equal(siteOf('127.0.0.1'), '127.0.0.1');
  assert.equal(siteOf('[::1]'), '::1');
  assert.equal(siteOf(''), '');
});

test('isIpHost 认 IPv4 与含冒号的 IPv6', () => {
  assert.equal(isIpHost('127.0.0.1'), true);
  assert.equal(isIpHost('::1'), true);
  assert.equal(isIpHost('example.com'), false);
});

test('topLevelSiteOf 只从可证明的来源推断，判不出来就是 null', () => {
  const same = topLevelSiteOf({ host: 'app.example.com', secFetchSite: 'same-origin', origin: null, referer: null });
  assert.equal(same.site, 'example.com');
  assert.equal(same.source, 'sec-fetch-site: same-origin');

  const none = topLevelSiteOf({ host: 'app.example.com', secFetchSite: 'none', origin: null, referer: null });
  assert.equal(none.site, 'example.com');

  const cross = topLevelSiteOf({
    host: 'cdn.example.net',
    secFetchSite: 'cross-site',
    origin: 'https://app.example.com',
    referer: null,
  });
  assert.equal(cross.site, 'example.com');

  const crossNoRef = topLevelSiteOf({ host: 'cdn.example.net', secFetchSite: 'cross-site', origin: null, referer: null });
  assert.equal(crossNoRef.site, null);
});

test('没有 sec-fetch-site 时，只有 Origin 主机与请求主机相同才认第一方', () => {
  const sameHost = topLevelSiteOf({ host: 'app.example.com', secFetchSite: null, origin: 'https://app.example.com', referer: null });
  assert.equal(sameHost.site, 'example.com');

  const otherHost = topLevelSiteOf({ host: 'app.example.com', secFetchSite: null, origin: 'https://other.test', referer: null });
  assert.equal(otherHost.site, null);

  const nothing = topLevelSiteOf({ host: 'app.example.com', secFetchSite: null, origin: null, referer: null });
  assert.equal(nothing.site, null);
  assert.equal(nothing.source, '没有 sec-fetch-site 也没有 Origin/Referer');
});

test('Referer 可作 Origin 的替代，但解析不了就弃权而不是猜', () => {
  const viaReferer = topLevelSiteOf({
    host: 'cdn.example.net',
    secFetchSite: 'cross-site',
    origin: null,
    referer: 'https://app.example.com/page',
  });
  assert.equal(viaReferer.site, 'example.com');

  const broken = topLevelSiteOf({ host: 'cdn.example.net', secFetchSite: 'cross-site', origin: 'not a url', referer: null });
  assert.equal(broken.site, null);
  assert.equal(broken.source, 'cross-site 且 Origin/Referer 无法解析');
});
