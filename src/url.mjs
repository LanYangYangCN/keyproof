// URL 拆分与规范化。纯叶子：不 import 任何内部模块。
//
// 这是整个项目的判据底座：**缓存键的第一级就是 URL**，而 URL 的"等价"有三个层次，
// 每一层错了都会让两个语义不同的请求共用一份缓存：
//
//   1. raw      —— 原样字节。服务端看到的就是这个。
//   2. loose    —— 确定等价的规范化：host 小写、去尾点、去默认端口、
//                  百分号十六进制大写、点段解析。这一层合并是安全的。
//   3. decoded  —— 再把 path 与 query 里的百分号转义解码（`%2F` → `/`）。
//                  这一层合并**不安全**：`/a%2Fb` 与 `/a/b` 是两个资源，
//                  但很多 CDN 与框架会先解码再比较，于是串味。
//
// 所以这里不做"统一规范化"，而是**把两个 URL 的关系分类**（classify），
// 让上层按关系类型决定报什么 —— 关系比键更有信息量。

const DEFAULT_PORTS = { http: '80', https: '443', ws: '80', wss: '443', ftp: '21' };

// RFC 3986 §5.2.4。new URL() 也会做，但第二实现才用它 —— 主实现必须手写，
// 否则两边调同一个规范化器，规范化本身的错误永远抓不到。
export function removeDotSegments(path) {
  let input = String(path ?? '');
  let output = '';
  while (input.length > 0) {
    if (input.startsWith('../')) input = input.slice(3);
    else if (input.startsWith('./')) input = input.slice(2);
    else if (input.startsWith('/./')) input = `/${input.slice(3)}`;
    else if (input === '/.') input = '/';
    else if (input.startsWith('/../')) {
      input = `/${input.slice(4)}`;
      output = output.slice(0, Math.max(0, output.lastIndexOf('/')));
    } else if (input === '/..') {
      input = '/';
      output = output.slice(0, Math.max(0, output.lastIndexOf('/')));
    } else if (input === '.' || input === '..') input = '';
    else {
      const next = input.indexOf('/', input.startsWith('/') ? 1 : 0);
      const seg = next === -1 ? input : input.slice(0, next);
      output += seg;
      input = next === -1 ? '' : input.slice(next);
    }
  }
  return output === '' ? '/' : output;
}

// 百分号转义的十六进制统一成大写：`%2f` 与 `%2F` 是同一个字节序列。
export function normalizePercent(s) {
  return String(s ?? '').replace(/%([0-9A-Fa-f]{2})/g, (_, hex) => `%${hex.toUpperCase()}`);
}

export function hasBadPercent(s) {
  return /%(?![0-9A-Fa-f]{2})/.test(String(s ?? ''));
}

// 只解码百分号转义，非法序列原样保留（不抛错 —— 一个坏 URL 不该让整次分析中断）。
export function decodePercent(s) {
  const text = String(s ?? '');
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch !== '%') {
      out += ch;
      continue;
    }
    const hex = text.slice(i + 1, i + 3);
    if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
      out += String.fromCharCode(Number.parseInt(hex, 16));
      i += 2;
    } else {
      out += ch;
    }
  }
  return out;
}

export function splitUrl(text) {
  const raw = String(text ?? '');
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#.*)?$/.exec(raw);
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  const authority = m[2];
  const path = m[3] === '' ? '/' : m[3];
  const query = m[4] === undefined ? null : m[4];

  const at = authority.lastIndexOf('@');
  const hostport = at === -1 ? authority : authority.slice(at + 1);
  let host;
  let port = null;
  if (hostport.startsWith('[')) {
    const end = hostport.indexOf(']');
    if (end === -1) return null;
    host = hostport.slice(0, end + 1);
    const rest = hostport.slice(end + 1);
    if (rest.startsWith(':')) port = rest.slice(1);
    else if (rest !== '') return null;
  } else {
    const i = hostport.lastIndexOf(':');
    if (i === -1) host = hostport;
    else {
      host = hostport.slice(0, i);
      port = hostport.slice(i + 1);
    }
  }
  if (host === '') return null;
  return { raw, scheme, host, port: port === '' ? null : port, path, query };
}

export function canonicalHost(host) {
  let h = String(host ?? '').toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

function effectivePort(u) {
  const p = u.port === null ? null : String(u.port);
  if (p === null) return null;
  return DEFAULT_PORTS[u.scheme] === p ? null : p;
}

// 三级键。raw 是服务端看到的，loose 是"确定安全"的合并，decoded 是"危险"的合并。
export function keyOf(u, level = 'loose') {
  if (!u) return null;
  const host = level === 'raw' ? u.host : canonicalHost(u.host);
  const port = level === 'raw' ? u.port : effectivePort(u);
  let path = u.path;
  let query = u.query;
  if (level !== 'raw') {
    path = removeDotSegments(normalizePercent(path));
    query = query === null ? null : normalizePercent(query);
  }
  // decoded 层连 query 一起解码：`?x=%2F` 与 `?x=/` 在服务端拿到的是同一个参数值，
  // 先解码再比键的实现同样会把它们合并。这一层本来就是"用来发现别人会怎么合并"，
  // 不是拿来当安全键的 —— 所以宁可合并得多，也不要漏。
  if (level === 'decoded') {
    path = decodePercent(path);
    query = query === null ? null : decodePercent(query);
  }
  return `${u.scheme}://${host}${port === null ? '' : `:${port}`}${path}${query === null ? '' : `?${query}`}`;
}

export function queryPairs(query) {
  if (query === null || query === undefined || query === '') return [];
  return String(query)
    .split('&')
    .filter((p) => p !== '')
    .map((p) => {
      const i = p.indexOf('=');
      return i === -1 ? [normalizePercent(p), ''] : [normalizePercent(p.slice(0, i)), normalizePercent(p.slice(i + 1))];
    });
}

// 参数是 splitUrl 的结果（URL 对象），不是 query 字符串。
// 内部必须取 a.query 去比多重集 —— 直接把对象丢给 queryPairs 会得到 "[object Object]"。
// 参数多重集相同、顺序不同 —— 很多 CDN 会排序后做键，这是风险点。
export function querySameSetDifferentOrder(a, b) {
  const pa = queryPairs(a.query).map(([k, v]) => `${k}=${v}`).sort();
  const pb = queryPairs(b.query).map(([k, v]) => `${k}=${v}`).sort();
  if (pa.length !== pb.length) return false;
  for (let i = 0; i < pa.length; i += 1) if (pa[i] !== pb[i]) return false;
  return keyOf(a, 'loose') !== keyOf(b, 'loose');
}

// 两个 URL 的关系。顺序很重要：先判"确定等价"，再判"确定不等价但易被合并"。
export function classify(a, b) {
  if (!a || !b) return 'unparsable';
  if (a.raw === b.raw) return 'identical';
  if (keyOf(a, 'loose') === keyOf(b, 'loose')) return 'equivalent';
  if (keyOf(a, 'decoded') === keyOf(b, 'decoded')) return 'decoded-equal';

  const la = keyOf(a, 'loose');
  const lb = keyOf(b, 'loose');
  if (la === lb) return 'equivalent';

  // 去掉 query 后相同，且参数多重集相同 → 只有顺序不同。
  const na = { ...a, query: null };
  const nb = { ...b, query: null };
  if (keyOf(na, 'loose') === keyOf(nb, 'loose') && querySameSetDifferentOrder(a, b)) return 'query-order-differs';

  // 只差一个尾斜杠。
  const sa = la.replace(/\?.*$/, '');
  const sb = lb.replace(/\?.*$/, '');
  if (sa === `${sb}/` || sb === `${sa}/`) return 'trailing-slash-differs';

  // 只差 path 的大小写。
  if (sa.toLowerCase() === sb.toLowerCase() && sa !== sb) return 'path-case-differs';

  return 'different';
}
