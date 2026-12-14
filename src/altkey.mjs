// 第二实现：用 WHATWG URL 序列化器算主键，与 url.mjs 的手写实现互相印证。
//
// 这不是"再写一遍"：两条路径的机制完全不同 ——
//   主实现：正则切分 + 手写 RFC 3986 点段消解 + 手工去默认端口。
//   第二实现：交给 `new URL()` 的序列化器，它自己会做 host 小写、去默认端口、点段消解。
// 所以两边同时错的可能性很低；一旦不一致，就是"这个 URL 的键在不同实现下不同"，
// 那本身就是要报的问题（KP043），而不是挑一个看起来对的继续跑。
//
// 已知差异（必须在文档里写明）：WHATWG 序列化器会把空格、`<>"{}|\^\`` 等字符
// 百分号编码，主实现不做。这类 URL 两边会不一致 —— 这是**真信号**，不是噪声。

const ABSENT = '\u0000absent';

function upperPercent(s) {
  return String(s ?? '').replace(/%[0-9a-f]{2}/g, (m) => m.toUpperCase());
}

export function altLooseKey(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl));
  } catch {
    // 实际不可达：能走到这里的 URL 已经过了 splitUrl 的 `scheme://` 正则，
    // 而 WHATWG 对同格式几乎照收（连 `%zz` 都不报错）。
    // 保留这条分支是为了让"第二实现算不出来"在类型上成立（null），
    // 调用方才不会以为它一定有值 —— 不是为了让测试能覆盖它。
    return null;
  }
  // u.host 已经小写、已经去掉默认端口；u.pathname 已经做过点段消解。
  const path = upperPercent(u.pathname === '' ? '/' : u.pathname);
  const search = u.search === '' ? '' : upperPercent(u.search);
  return `${u.protocol}//${u.host}${path}${search}`;
}

export function altPrimaryKey(entry) {
  const key = altLooseKey(entry.url.raw);
  return key === null ? null : `${entry.method} ${key}`;
}

// 次键独立重算：不看 entry.vary，而是重新扫一遍响应头。
export function altSecondaryKey(entry) {
  const raw = entry.resHeaders.vary;
  if (raw === undefined) return '';
  const fields = String(raw)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s !== '' && s !== '*');
  return fields.map((f) => `${f}=${entry.reqHeaders[f] === undefined ? ABSENT : entry.reqHeaders[f]}`).join('\u0001');
}

export function altCacheKey(entry) {
  const p = altPrimaryKey(entry);
  if (p === null) return null;
  return `${p}|${altSecondaryKey(entry)}`;
}
