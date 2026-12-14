// 主流程：把一份录制变成「finding 列表 + 三值结论」。
//
// 判据只有一句（keys.mjs 顶部）：**一把键健全，当且仅当录制里观测到的、
// 确实改变了响应的每一个维度，都被这把键区分。** 下面所有代码都是这句话的展开：
//   缓存键  → 主键（method + 规范化 URL）× 次键（Vary 字段）
//   分区键  → （顶层站点, cookie 的域）
//
// 三条自我约束：
//   1. 每个组只报一个见证对。读者只需要一个能复现的例子，N² 条只会埋掉结论。
//   2. 结论落到枚举值（refuted / proven / unknown / none），不落到"非空"。
//   3. 「响应全部相同」不算 proven —— 那是没有变化可归因，属于 unknown（铁律 102）。

import { classify, hasBadPercent, keyOf } from './url.mjs';
import { analyzeCookies } from './chips.mjs';
import { analyzeGroup, groupByPrimary } from './observe.mjs';
import { cacheability, contradictions } from './vary.mjs';
import { headerValue, varyCovers } from './keys.mjs';
import { parseSetCookie } from './cookie.mjs';
import { crosscheckPrimary } from './crosscheck.mjs';
import { RULE_BY_CODE, sortFindings } from './rules.mjs';

const CACHEABLE_METHODS = new Set(['GET', 'HEAD']);

// 这些关系下，两条 URL 在"宽松规范化"里仍是不同的键，但很多 CDN / 框架会先合并再查缓存。
const EASILY_MERGED = new Set(['query-order-differs', 'trailing-slash-differs', 'path-case-differs']);

const RELATION_TEXT = {
  'query-order-differs': 'query 参数多重集相同、只有顺序不同',
  'trailing-slash-differs': '只差一个尾斜杠',
  'path-case-differs': '只差 path 的大小写',
  'decoded-equal': '解码后相同（`%2F` 与 `/`）',
};

const CONTRADICTION_TEXT = {
  'no-store-and-public': 'no-store 与 public 并存：一边说别存，一边说可以共享存',
  'no-store-and-s-maxage': 'no-store 与 s-maxage 并存：一边说别存，一边给了共享缓存的保鲜期',
  'private-and-public': 'private 与 public 并存：两句话互相否定',
  'private-and-s-maxage': 'private 与 s-maxage 并存：一边只允许浏览器存，一边给了共享缓存的保鲜期',
  'vary-star-and-max-age': 'Vary: * 与 max-age/s-maxage 并存：一条说不能被任何请求复用，一条给了保鲜期',
};

// 配对规模上限。超过就跳过并在报告里说出来 —— 静默跳过等于假绿（铁律 16）。
const MAX_PAIRWISE = 20000;

function finding(code, entry, detail, raw) {
  const rule = RULE_BY_CODE.get(code);
  if (!rule) throw new Error(`未定义的规则编号：${code}`);
  const out = { code, severity: rule.severity, title: rule.title, entry, detail };
  if (raw !== undefined && raw !== null && raw !== '') out.raw = String(raw);
  return out;
}

function describeVaryProblem(p) {
  if (p.code === 'empty-item') return '有空项（多余的逗号）';
  if (p.code === 'not-a-token') return `「${p.name}」不是合法 token`;
  if (p.code === 'not-lowercase') return `「${p.name}」不是小写（应写成 ${p.name.toLowerCase()}）`;
  if (p.code === 'duplicate') return `「${p.name}」重复出现`;
  return p.code;
}

function firstPair(list, predicate) {
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      if (predicate(list[i], list[j])) return [list[i], list[j]];
    }
  }
  return null;
}

function coversField(a, b, name) {
  if (a.vary.star) return true;
  if (!a.vary.fields.includes(name)) return false;
  return headerValue(a, name) !== headerValue(b, name);
}

export function analyze(recording, options = {}) {
  const level = options.level ?? 'loose';
  const entries = recording.entries;
  const findings = [];
  const skipped = [];

  // ── 单条层面：每条响应自己就能判的事 ────────────────────────────────
  for (const e of entries) {
    if (!e.hasResponse) {
      findings.push(
        finding('KP042', e.index, `第 ${e.index + 1} 条（${e.method} ${e.url.raw}）没有响应：键健全性对它不可判，已排除`),
      );
      continue;
    }

    if (hasBadPercent(e.url.raw)) {
      findings.push(
        finding(
          'KP007',
          e.index,
          `URL 里有非法的百分号转义（% 后不是两位十六进制）：${e.url.raw} —— 不同实现的键会算出不同结果`,
          e.url.raw,
        ),
      );
    }

    if (e.topLevelSite === null && e.setCookies.length > 0) {
      findings.push(
        finding(
          'KP040',
          e.index,
          `顶层站点判不出来（${e.topLevelSource}），但这条响应设置了 ${e.setCookies.length} 条 cookie —— 分区键不可判`,
        ),
      );
    }

    for (const c of contradictions(e.cc, e.vary)) {
      findings.push(
        finding('KP003', e.index, CONTRADICTION_TEXT[c.code] ?? c.code, e.resHeaders['cache-control']),
      );
    }

    if (e.vary.problems.length > 0) {
      const seen = new Set();
      const parts = [];
      for (const p of e.vary.problems) {
        const text = describeVaryProblem(p);
        if (seen.has(text)) continue;
        seen.add(text);
        parts.push(text);
      }
      findings.push(finding('KP004', e.index, `Vary: ${e.vary.raw} —— ${parts.join('；')}`, e.vary.raw));
    }

    if (!CACHEABLE_METHODS.has(e.method) && (e.cc.maxAge !== null || e.cc.sMaxAge !== null)) {
      const which = e.cc.sMaxAge !== null ? `s-maxage=${e.cc.sMaxAge}` : `max-age=${e.cc.maxAge}`;
      findings.push(
        finding(
          'KP009',
          e.index,
          `${e.method} 的响应声明了 ${which} —— ${e.method} 不是可缓存方法，这条声明会被规范的缓存忽略，但一个不严谨的实现会当真`,
          e.resHeaders['cache-control'],
        ),
      );
    }

    if (e.resHeaders.age !== undefined && e.cc.maxAge === null && e.cc.sMaxAge === null) {
      findings.push(
        finding(
          'KP011',
          e.index,
          `响应带 Age: ${e.resHeaders.age}，说明它已经过了一个缓存，却没有任何显式保鲜期 —— 那个缓存只能靠启发式（常见是按 Last-Modified 的 10%）决定还能存多久`,
        ),
      );
    }
  }

  // ── 主键分组：键碰撞与 Vary 覆盖 ────────────────────────────────────
  const groups = [];
  for (const [key, group] of groupByPrimary(entries, level)) {
    const g = analyzeGroup(key, group);
    groups.push(g);

    if (g.varyInconsistent) {
      findings.push(
        finding(
          'KP002',
          g.varyInconsistent.a.index,
          `同一主键（${key}）下 Vary 声明不一致：一条是「${g.varyInconsistent.va}」，另一条是「${g.varyInconsistent.vb}」 —— 缓存里先存了哪一条，决定了后续谁能命中`,
          g.varyInconsistent.a.vary.raw,
        ),
      );
    }

    if (g.collision) {
      const { a, b, dims } = g.collision;
      // 若这对请求**只有** Cookie 不同、Vary 没列 Cookie、而响应可共享缓存 ——
      // 那是 KP031 的完整故事（个性化 + 共享缓存），KP001 只说"碰撞"会丢掉原因。
      // 同一对只报最有信息量的那条，不让读者在两条 finding 里自己拼因果。
      const cookieOnly =
        dims.length === 1 &&
        dims[0] === 'cookie' &&
        !coversField(a, b, 'cookie') &&
        (cacheability(a.cc, a.vary, a.status).kind === 'shared' ||
          cacheability(b.cc, b.vary, b.status).kind === 'shared');
      if (!cookieOnly) {
        const rel = classify(a.url, b.url);
        const urlText =
          rel === 'identical'
            ? '两次请求的 URL 与方法完全相同'
            : '两条 URL 在宽松规范化后相同（只差大小写 / 默认端口 / 点段 / 百分号大小写）';
        const headText =
          dims.length === 0
            ? '请求头也没有任何差异'
            : `只有这些请求头不同：${dims.join(', ')}（Vary 没列它们）`;
        findings.push(
          finding(
            'KP001',
            Math.min(a.index, b.index),
            `${urlText}，${headText}，响应却不同 —— 缓存会把其中一条发给另一条的请求方`,
            a.url.raw,
          ),
        );
      }
    }

    if (g.allSame && g.size >= 2) {
      findings.push(
        finding(
          'KP008',
          group[0].index,
          `同一主键（${key}）出现 ${g.size} 次，响应签名全部相同 —— 这一组没有观测到变化，因此不构成「键健全」的证据`,
        ),
      );
    }

    if (g.overKeyed.length > 0) {
      findings.push(
        finding(
          'KP010',
          group[0].index,
          `Vary 列了 ${g.overKeyed.join(', ')}，但在这一组 ${g.size} 次请求里取值始终相同 —— 每多一个维度，命中率就按该维度的取值数再除一次`,
          group[0].vary.raw,
        ),
      );
    }
  }

  // ── 跨组：危险合并（解码后相同）与易被合并（尾斜杠 / 参数序 / path 大小写）──
  const byDecoded = new Map();
  for (const e of entries) {
    if (!e.hasResponse) continue;
    const d = keyOf(e.url, 'decoded');
    if (!byDecoded.has(d)) byDecoded.set(d, []);
    byDecoded.get(d).push(e);
  }
  for (const [, list] of byDecoded) {
    if (list.length < 2) continue;
    const pair = firstPair(list, (a, b) => {
      // 宽松键相同 → 已经落在同一个主键组里，由 KP001 负责，这里不重复报。
      if (keyOf(a.url, 'loose') === keyOf(b.url, 'loose')) return false;
      if (a.signature === b.signature) return false;
      return !varyCovers(a, b);
    });
    if (!pair) continue;
    const [a, b] = pair;
    findings.push(
      finding(
        'KP005',
        Math.min(a.index, b.index),
        `${RELATION_TEXT['decoded-equal']}的两条 URL 拿到了不同响应：${a.url.raw} 与 ${b.url.raw} —— 先解码再比较的实现会把它们合成一个键`,
        a.url.raw,
      ),
    );
  }

  const byHostMethod = new Map();
  for (const e of entries) {
    if (!e.hasResponse) continue;
    const bucket = `${e.method} ${e.host}`;
    if (!byHostMethod.has(bucket)) byHostMethod.set(bucket, []);
    byHostMethod.get(bucket).push(e);
  }
  for (const [bucket, list] of byHostMethod) {
    if (list.length < 2) continue;
    const pairs = (list.length * (list.length - 1)) / 2;
    if (pairs > MAX_PAIRWISE) {
      skipped.push({ bucket, pairs, reason: `超过单桶配对上限 ${MAX_PAIRWISE}` });
      continue;
    }
    const pair = firstPair(list, (a, b) => {
      if (a.signature === b.signature) return false;
      if (keyOf(a.url, 'loose') === keyOf(b.url, 'loose')) return false;
      const rel = classify(a.url, b.url);
      if (!EASILY_MERGED.has(rel)) return false;
      return !varyCovers(a, b);
    });
    if (!pair) continue;
    const [a, b] = pair;
    const rel = classify(a.url, b.url);
    findings.push(
      finding(
        'KP006',
        Math.min(a.index, b.index),
        `两条 URL ${RELATION_TEXT[rel] ?? rel}（${a.url.raw} 与 ${b.url.raw}），响应不同，而 Vary 没有区分它们 —— 多数 CDN 会先合并再查缓存，这时两份内容会串`,
        a.url.raw,
      ),
    );
  }

  // ── 分区键（CHIPS）────────────────────────────────────────────────
  for (const f of analyzeCookies(entries)) {
    findings.push(finding(f.code, f.entry, f.detail, f.raw));
  }

  // ── 两把键的交点：共享缓存 × 个性化状态 ────────────────────────────
  for (const e of entries) {
    if (!e.hasResponse) continue;
    const cab = cacheability(e.cc, e.vary, e.status);

    if (cab.kind === 'shared' && e.setCookies.length > 0) {
      findings.push(
        finding(
          'KP030',
          e.index,
          `可共享缓存（${cab.reason}）的响应里带了 ${e.setCookies.length} 条 Set-Cookie —— 缓存键不含用户维度，这条响应连同 cookie 会被原样发给下一个请求方`,
          e.setCookies[0],
        ),
      );
    }

    if (cab.kind === 'shared') {
      const partitioned = e.setCookies
        .map((line) => parseSetCookie(line))
        .filter((c) => c.ok && c.attrs.partitioned);
      if (partitioned.length > 0) {
        findings.push(
          finding(
            'KP032',
            e.index,
            `可共享缓存（${cab.reason}）的响应里设置了分区 cookie（${partitioned.map((c) => c.name).join(', ')}）—— 响应一旦被共享缓存复用，分区就被抹平成"一个分区"`,
            partitioned[0].raw,
          ),
        );
      }
    }

    if (e.cc.sMaxAge !== null && (e.vary.star || e.vary.fields.includes('cookie'))) {
      findings.push(
        finding(
          'KP033',
          e.index,
          `Vary 覆盖了 cookie（${e.vary.star ? '*' : 'cookie'}），同时又声明 s-maxage=${e.cc.sMaxAge} —— 每个用户的 cookie 都成为一个独立变体，共享缓存的命中率会掉到接近 0`,
          e.resHeaders['cache-control'],
        ),
      );
    }
  }

  // KP031：cookie 变了、响应也变了，而 Vary 没列 Cookie，且这条响应能被共享缓存存下来。
  for (const g of groups) {
    if (!g.cookieDiffering) continue;
    const { a, b } = g.cookieDiffering;
    if (coversField(a, b, 'cookie')) continue;
    const ca = cacheability(a.cc, a.vary, a.status);
    const cb = cacheability(b.cc, b.vary, b.status);
    if (ca.kind !== 'shared' && cb.kind !== 'shared') continue;
    const which = ca.kind === 'shared' ? ca.reason : cb.reason;
    findings.push(
      finding(
        'KP031',
        Math.min(a.index, b.index),
        `两次请求的 Cookie 不同、响应也不同，而 Vary 没列 Cookie —— 这条响应又能被共享缓存存下来（${which}），于是 B 的请求会命中 A 的那份`,
      ),
    );
  }

  // ── 互证：两套主键实现 ─────────────────────────────────────────────
  const mismatches = crosscheckPrimary(entries);
  for (const m of mismatches) {
    findings.push(
      finding(
        'KP043',
        m.entry,
        `主键在两套实现下不同：主实现算出「${m.main}」，WHATWG 序列化器算出「${m.alt}」—— 键本身不确定，碰撞判定弃权`,
        m.url,
      ),
    );
  }

  // ── 整体弃权：没有任何主键出现两次 ─────────────────────────────────
  // 但若跨组已经证伪了键（KP005），就不能再说"整体不可判" ——
  // 同一份输出里两句话互相否定，是读者最难发现的那种错。
  const respondedCount = entries.filter((e) => e.hasResponse).length;
  const multiGroups = groups.filter((g) => g.size >= 2);
  const refutedSoFar = findings.some((f) => f.code === 'KP001' || f.code === 'KP005' || f.code === 'KP031');
  if (multiGroups.length === 0 && !refutedSoFar) {
    findings.push(
      finding(
        'KP041',
        undefined,
        respondedCount < 2
          ? `只有 ${respondedCount} 条有响应的记录 —— 没有可比较的对象，键健全性整体不可判`
          : `${respondedCount} 条有响应的记录里，每个 (method, URI) 都只出现一次 —— 没有可比较的对象，键健全性整体不可判`,
      ),
    );
  }

  // ── 三值结论 ──────────────────────────────────────────────────────
  const refuting = findings.filter((f) => f.code === 'KP001' || f.code === 'KP005' || f.code === 'KP031');
  const coveredAny = groups.some((g) => g.covered !== null);
  const crosscheckFailed = mismatches.length > 0;
  const varyInconsistent = findings.some((f) => f.code === 'KP002');

  let keySoundness;
  let keySoundnessReason;
  if (refuting.length > 0) {
    keySoundness = 'refuted';
    keySoundnessReason = `观测到 ${refuting.length} 处键未覆盖的变化（${[...new Set(refuting.map((f) => f.code))].join(', ')}）`;
  } else if (crosscheckFailed || varyInconsistent) {
    // 键本身没定下来：一边是两套实现算出的主键不同，一边是同一主键下 Vary 声明不同。
    // 这两种情况下"未观测到碰撞"没有意义 —— 判定所依赖的键还在漂。
    keySoundness = 'unknown';
    keySoundnessReason = crosscheckFailed
      ? '两套主键实现结论不一致，键本身不确定'
      : '同一主键下的 Vary 声明不一致，哪一份生效取决于先存了哪一条';
  } else if (!coveredAny) {
    keySoundness = 'unknown';
    keySoundnessReason =
      multiGroups.length === 0
        ? '没有任何主键出现两次'
        : '有多次请求，但响应全部相同 —— 没有变化可归因';
  } else {
    keySoundness = 'proven';
    keySoundnessReason = `观测到 ${groups.filter((g) => g.covered !== null).length} 组「响应不同且被 Vary 覆盖」的见证`;
  }

  // 分区键：四值。none 是"这一维不适用"，与 unknown（判不出来）不是一回事。
  const cookieStats = { total: 0, partitioned: 0 };
  for (const e of entries) {
    for (const line of e.setCookies) {
      const c = parseSetCookie(line);
      if (!c.ok) continue;
      cookieStats.total += 1;
      if (c.attrs.partitioned) cookieStats.partitioned += 1;
    }
  }
  const partitionRefuting = findings.filter((f) => f.code === 'KP020' || f.code === 'KP021');
  let partitionSoundness;
  let partitionSoundnessReason;
  if (cookieStats.partitioned === 0) {
    partitionSoundness = 'none';
    partitionSoundnessReason = '录制里没有分区 cookie，这一维不适用';
  } else if (partitionRefuting.length > 0) {
    partitionSoundness = 'refuted';
    partitionSoundnessReason = `${partitionRefuting.length} 处分区失效（${[...new Set(partitionRefuting.map((f) => f.code))].join(', ')}）`;
  } else if (findings.some((f) => f.code === 'KP040')) {
    partitionSoundness = 'unknown';
    partitionSoundnessReason = '顶层站点判不出来，分区键算不出来';
  } else {
    partitionSoundness = 'proven';
    partitionSoundnessReason = `${cookieStats.partitioned} 条分区 cookie 都带 Secure、没有同名混用、顶层站点可判`;
  }

  const cacheKind = { shared: 0, private: 0, uncacheable: 0, unknown: 0 };
  for (const e of entries) {
    if (!e.hasResponse) continue;
    cacheKind[cacheability(e.cc, e.vary, e.status).kind] += 1;
  }

  return {
    format: recording.format,
    entries,
    groups,
    findings: sortFindings(findings),
    skipped,
    stats: {
      entryCount: entries.length,
      respondedCount,
      groupCount: groups.length,
      multiGroupCount: multiGroups.length,
      pairCount: groups.reduce((n, g) => n + g.pairs, 0),
      keySoundness,
      keySoundnessReason,
      partitionSoundness,
      partitionSoundnessReason,
      cookieCount: cookieStats.total,
      partitionedCount: cookieStats.partitioned,
      cacheability: cacheKind,
    },
  };
}
