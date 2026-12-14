// 站点的可注册域（eTLD+1）与顶层站点推断。
//
// 分区键是 `(顶层站点, cookie 的域)` —— 所以"顶层站点"必须是可注册域，
// 不是主机名：`a.example.com` 与 `b.example.com` 属于同一个站点，分区键相同。
// 这一点写错，CHIPS 的判据整个失效（会把同站当跨站，或者反过来）。
//
// 只依赖 url.mjs 的 canonicalHost：主机名规范化必须只有一份实现。
// 两份副本的后果不是"重复"，而是同一个主机名在两条判据里被规范化成两个样子。

import { canonicalHost } from './url.mjs';

export { canonicalHost };

// 内嵌的常见多标签公共后缀，**不是完整 PSL**。命中才归并，未命中按"最后两段"处理。
// 取舍与 cookiejarproof 一致：宁可漏判（把 co.uk 当普通域），也不要误判。
const MULTI_SUFFIX = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'ltd.uk', 'plc.uk',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.nz', 'net.nz', 'org.nz',
  'com.br', 'com.mx', 'com.ar', 'com.tr', 'com.ru', 'com.tw', 'com.hk', 'com.sg',
  'co.in', 'net.in', 'org.in', 'co.za', 'co.kr', 'or.kr',
  'github.io', 'vercel.app', 'netlify.app', 'pages.dev', 'workers.dev', 'herokuapp.com',
]);

export function isIpHost(host) {
  const h = canonicalHost(host);
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(h) || h.includes(':');
}

// eTLD+1。IP 与单标签主机原样返回（它们本身就是"站点"）。
export function siteOf(host) {
  const h = canonicalHost(host);
  if (h === '' || isIpHost(h)) return h;
  const labels = h.split('.');
  if (labels.length <= 2) return h;
  const lastTwo = labels.slice(-2).join('.');
  if (MULTI_SUFFIX.has(lastTwo)) {
    return labels.length >= 3 ? labels.slice(-3).join('.') : lastTwo;
  }
  return lastTwo;
}

const SAME = new Set(['same-origin', 'same-site']);

// 顶层站点：从三条可证明的来源推断，判不出来就是 null。
//   sec-fetch-site = same-origin / same-site / none → 顶层就是它自己
//   sec-fetch-site = cross-site                     → 顶层在 Origin / Referer 里
//   没有 sec-fetch-site                             → 只能靠 Origin/Referer 证"同主机"
// 这里刻意不从 `Referer` 推断"跨站但同站"的中间态：推断错会把同站当跨站，
// 造出假的 CHIPS 告警，而漏判只是少说一句话。
export function topLevelSiteOf({ host, secFetchSite, origin, referer }) {
  const self = siteOf(host);
  const sfs = secFetchSite === null || secFetchSite === undefined ? null : String(secFetchSite).toLowerCase();

  if (sfs !== null && (SAME.has(sfs) || sfs === 'none')) return { site: self, source: `sec-fetch-site: ${sfs}` };
  if (sfs === 'cross-site') {
    const ref = origin ?? referer;
    if (ref === null || ref === undefined) return { site: null, source: 'cross-site 但缺 Origin/Referer' };
    try {
      const u = new URL(String(ref));
      return { site: siteOf(u.hostname), source: 'sec-fetch-site: cross-site + Origin/Referer' };
    } catch {
      return { site: null, source: 'cross-site 且 Origin/Referer 无法解析' };
    }
  }
  // 没有 sec-fetch-site：只有 Origin/Referer 的主机与请求主机相同，才能证"第一方"。
  const ref = origin ?? referer;
  if (ref !== null && ref !== undefined) {
    try {
      const u = new URL(String(ref));
      if (canonicalHost(u.hostname) === canonicalHost(host)) return { site: self, source: 'Origin 主机与请求主机相同' };
      return { site: null, source: 'Origin 是另一台主机，但缺 sec-fetch-site，无法确认顶层' };
    } catch {
      return { site: null, source: 'Origin/Referer 无法解析' };
    }
  }
  return { site: null, source: '没有 sec-fetch-site 也没有 Origin/Referer' };
}
