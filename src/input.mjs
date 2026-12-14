// 录制归一化：HAR 与简化格式都收，输出同一种内部结构。
//
// 归一化阶段只做"事实提取"，不做判定。唯一的例外是顶层站点 ——
// 它必须是三值（可注册域 / null），因为"判不出来"从这一刻起就要被传递下去，
// 而不是被一个默认值兜住（默认成"同站"会让 CHIPS 的判据全部失效）。

import { splitUrl } from './url.mjs';
import { parseCacheControl, parseVary } from './vary.mjs';
import { canonicalHost, topLevelSiteOf } from './site.mjs';

// kind 决定退出码：'empty' 是"没有可判定的对象"（弃权 3），其余是"输入用不了"（用法错误 2）。
// 这条区分不能靠 message 字符串匹配 —— 消息随时会改，退出码不该跟着改。
export class InputError extends Error {
  constructor(message, kind = 'usage') {
    super(message);
    this.kind = kind;
  }
}

// 32 位 FNV-1a。只用来比较"两次响应体是不是同一份"，不用于任何安全用途。
export function bodyHash(text) {
  let h = 0x811c9dc5;
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function pairsOf(raw) {
  const out = [];
  if (Array.isArray(raw)) {
    for (const h of raw) {
      if (typeof h === 'string') {
        const i = h.indexOf(':');
        if (i > 0) out.push([h.slice(0, i).trim().toLowerCase(), h.slice(i + 1).trim()]);
        continue;
      }
      if (Array.isArray(h) && h.length === 2) {
        out.push([String(h[0]).toLowerCase(), String(h[1])]);
        continue;
      }
      if (!h || typeof h !== 'object') continue;
      const name = h.name ?? h.key;
      if (typeof name !== 'string' || h.value === undefined) continue;
      out.push([name.toLowerCase(), String(h.value)]);
    }
    return out;
  }
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) out.push([String(k).toLowerCase(), String(v)]);
  }
  return out;
}

function headerMap(pairs) {
  const map = {};
  for (const [k, v] of pairs) {
    if (map[k] === undefined) map[k] = v;
    else map[k] = `${map[k]}, ${v}`;
  }
  return map;
}

// 响应"内容"的指纹。刻意排除易变头（date / age / via / server / x-cache / cf-ray）：
// 把它们算进去，同一份内容会因为请求时间不同而被判成"响应不同"，从而造出大量假碰撞。
// 反过来，etag / last-modified / location / set-cookie 必须算进去，它们改变的是语义。
const CONTENT_HEADERS = ['content-type', 'content-length', 'etag', 'last-modified', 'location', 'content-language'];

export function responseSignature(entry) {
  const h = entry.resHeaders;
  const parts = [String(entry.status)];
  for (const name of CONTENT_HEADERS) parts.push(`${name}=${h[name] ?? ''}`);
  parts.push(`set-cookie=${[...entry.setCookies].sort().join('\u0000')}`);
  parts.push(`body=${entry.bodyHash ?? ''}`);
  return parts.join('\u0001');
}

export function normalizeRecording(raw) {
  if (!raw || typeof raw !== 'object') throw new InputError('录制不是 JSON 对象');
  const har = raw.log && Array.isArray(raw.log.entries) ? raw.log.entries : null;
  const list = har ?? (Array.isArray(raw.entries) ? raw.entries : null);
  if (!list) throw new InputError('既不是 HAR（log.entries 数组）也不是简单格式（entries 数组）');
  if (list.length === 0) throw new InputError('entries 为空：没有可判定的对象', 'empty');

  const entries = list.map((e, index) => {
    const req = har ? e.request ?? {} : e;
    const res = har ? e.response ?? null : e.response ?? null;
    const urlText = req.url;
    if (typeof urlText !== 'string') throw new InputError(`第 ${index + 1} 条缺少 request.url`);
    const parsed = splitUrl(urlText);
    if (!parsed) throw new InputError(`第 ${index + 1} 条的 url 无法解析：${urlText}`);

    const reqPairs = pairsOf(req.headers);
    const resPairs = res ? pairsOf(res.headers) : [];
    const reqHeaders = headerMap(reqPairs);
    const resHeaders = headerMap(resPairs);
    const setCookies = resPairs.filter(([n]) => n === 'set-cookie').map(([, v]) => v);

    const hasResponse = Boolean(res) && (res.status === undefined || Number(res.status) !== 0);
    const status = hasResponse ? Number(res.status ?? 0) : null;
    const body = hasResponse ? (har ? res.content?.text : e.body) : undefined;
    const bodyHashValue = typeof body === 'string' ? bodyHash(body) : null;

    const topLevel = topLevelSiteOf({
      host: parsed.host,
      secFetchSite: reqHeaders['sec-fetch-site'] ?? null,
      origin: reqHeaders.origin ?? null,
      referer: reqHeaders.referer ?? null,
    });

    const entry = {
      index,
      method: String(req.method ?? 'GET').toUpperCase(),
      url: parsed,
      host: canonicalHost(parsed.host),
      path: parsed.path,
      reqHeaders,
      resHeaders,
      status,
      setCookies,
      hasResponse,
      bodyHash: bodyHashValue,
      bodyKnown: typeof body === 'string',
      topLevelSite: topLevel.site,
      topLevelSource: topLevel.source,
      cookieHeader: reqHeaders.cookie ?? null,
      timeMs: typeof (har ? e.startedDateTime : e.startedAt) === 'string' ? Date.parse(har ? e.startedDateTime : e.startedAt) : null,
    };
    entry.vary = parseVary(resHeaders.vary ?? null);
    entry.cc = parseCacheControl(resHeaders['cache-control'] ?? null);
    entry.signature = responseSignature(entry);
    return entry;
  });

  return { format: har ? 'har' : 'simple', entries };
}
