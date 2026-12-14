// 分区键（CHIPS）的判据。
//
// 分区键是 `(顶层站点, cookie 的域)` 这个二元组。它有两个独立的要求：
//   1. **能成立**：Partitioned 必须带 Secure，否则整条被拒收（规范硬要求）。
//   2. **真的在分区**：同名 cookie 不能既有分区版本又有非分区版本 ——
//      那样同一个请求会带两个同名 cookie，服务端取第一个，分区等于白做。
//
// 第 2 条是这里最有价值的一条，因为它**不需要回放 jar** 就能判：
// 只看"同名 cookie 的属性是否一致"就够了。

import { parseSetCookie } from './cookie.mjs';
import { siteOf } from './site.mjs';

export function isFirstParty(entry) {
  if (entry.topLevelSite === null) return null;
  return entry.topLevelSite === siteOf(entry.host);
}

export function analyzeCookies(entries) {
  const findings = [];
  const byName = new Map();
  const partitionedSeen = new Map();

  for (const e of entries) {
    if (!e.hasResponse) continue;
    for (const line of e.setCookies) {
      const c = parseSetCookie(line);
      if (!c.ok) continue;
      const rec = { entry: e, cookie: c };
      if (!byName.has(c.name)) byName.set(c.name, []);
      byName.get(c.name).push(rec);
      if (c.attrs.partitioned) {
        if (!partitionedSeen.has(c.name)) partitionedSeen.set(c.name, []);
        partitionedSeen.get(c.name).push(rec);
      }
    }
  }

  for (const e of entries) {
    if (!e.hasResponse) continue;
    for (const line of e.setCookies) {
      const c = parseSetCookie(line);
      if (!c.ok) continue;
      const a = c.attrs;

      if (a.partitioned && !a.secure) {
        findings.push({
          code: 'KP020',
          entry: e.index,
          detail: `${c.name} 带 Partitioned 但没有 Secure —— 浏览器会整条拒收，分区键根本不存在`,
          raw: line,
        });
      }
      if (a.partitioned && a.domain !== null) {
        findings.push({
          code: 'KP022',
          entry: e.index,
          detail: `${c.name} 的 Domain=${a.domain} 让作用域跨子域，但分区键是（顶层站点, 域）—— 同一分区内的所有子域共用一条，容易误以为它按子域隔离`,
          raw: line,
        });
      }
      if (!a.partitioned && (e.reqHeaders['sec-fetch-site'] ?? '').toLowerCase() === 'cross-site') {
        findings.push({
          code: 'KP024',
          entry: e.index,
          detail: `${c.name} 在跨站上下文里设置，但没有 Partitioned —— CHIPS 生效的浏览器会拦掉它`,
          raw: line,
        });
      }
    }
  }

  // 同名 cookie 的分区属性不一致：这是"分区白做"最直接的形态。
  for (const [name, recs] of byName) {
    const on = recs.filter((r) => r.cookie.attrs.partitioned);
    const off = recs.filter((r) => !r.cookie.attrs.partitioned);
    if (on.length > 0 && off.length > 0) {
      const first = recs[0].entry.index;
      findings.push({
        code: 'KP021',
        entry: first,
        detail:
          `${name} 有 ${on.length} 条分区版本、${off.length} 条非分区版本 —— ` +
          '同一个请求会同时带上两条同名 cookie，服务端取第一个时永远是先排序的那条，分区没起作用',
        raw: recs[0].cookie.raw,
      });
    }
  }

  // 分区 cookie 只在第一方上下文出现：分区键与不分区等价，白加属性。
  for (const [name, recs] of partitionedSeen) {
    const flags = recs.map((r) => isFirstParty(r.entry));
    if (flags.length > 0 && flags.every((f) => f === true)) {
      findings.push({
        code: 'KP023',
        entry: recs[0].entry.index,
        detail: `${name} 的 ${recs.length} 次设置全部发生在第一方上下文（顶层站点 == 请求站点），分区键与不分区等价`,
        raw: recs[0].cookie.raw,
      });
    }
  }

  return findings;
}
