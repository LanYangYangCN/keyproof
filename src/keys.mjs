// 两把键的定义与"覆盖"判据。
//
// 一把键健全，当且仅当：**录制里观测到的、确实改变了响应的每一个维度，都被这把键区分。**
// 反过来，如果两个请求在主键与全部次键上都相同，而响应不同 —— 那就是键碰撞，
// 不需要任何推断：缓存必然把其中一条发给另一条的请求方。
//
// 这就是全部判据。剩下的都是它的两个实例：
//   缓存键 = (method, URI) × Vary 列出的字段
//   分区键 = (顶层站点, cookie 的域)

import { keyOf } from './url.mjs';

// 主键。level 决定 URL 被合并到什么程度（见 url.mjs 的三级键）。
export function primaryKey(entry, level = 'loose') {
  return `${entry.method} ${keyOf(entry.url, level)}`;
}

// 次键。**缺失的字段必须与"存在但为空"区分开**：`Vary: Accept-Encoding` 下，
// 一个请求没带这个头、另一个带了空值，缓存必须把它们当不同变体（RFC 9111 §4.1）。
const ABSENT = '\u0000absent';

export function headerValue(entry, name) {
  const v = entry.reqHeaders[name];
  return v === undefined ? ABSENT : v;
}

export function secondaryKey(entry, vary = entry.vary) {
  return vary.fields.map((f) => `${f}=${headerValue(entry, f)}`).join('\u0001');
}

export function cacheKeyOf(entry, level = 'loose') {
  return `${primaryKey(entry, level)}|${secondaryKey(entry)}`;
}

// Vary 是否把这对请求区分开。`Vary: *` 表示不可复用，所以它"覆盖"一切 ——
// 不是因为它区分了，而是因为这条响应根本不会被拿去服务另一个请求。
export function varyCovers(a, b, vary = a.vary) {
  if (vary.star) return true;
  if (vary.fields.length === 0) return false;
  return vary.fields.some((f) => headerValue(a, f) !== headerValue(b, f));
}

export function diffDimensions(a, b) {
  const names = new Set([...Object.keys(a.reqHeaders), ...Object.keys(b.reqHeaders)]);
  const out = [];
  for (const n of [...names].sort()) {
    if (headerValue(a, n) !== headerValue(b, n)) out.push(n);
  }
  return out;
}

// 同一对请求里，Vary 声明了但实际没起作用的字段（"过细"）。
export function redundantVaryFields(a, b, vary = a.vary) {
  if (vary.star) return [];
  return vary.fields.filter((f) => headerValue(a, f) === headerValue(b, f));
}

// 分区键：顶层站点的可注册域 + cookie 的域。缺任何一边就是 null（不可判定）。
export function partitionKeyOf(entry, cookie) {
  if (!cookie.attrs.partitioned) return null;
  if (entry.topLevelSite === null) return null;
  const domain = cookie.attrs.domain === null ? entry.host : String(cookie.attrs.domain).toLowerCase().replace(/^\./, '');
  return `${entry.topLevelSite}|${domain}`;
}
