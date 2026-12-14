// 按主键分组，并逐组找出"碰撞"与"覆盖"的见证对。
//
// 关键取舍：**一个组只报一个见证对**。报全部两两组合会让输出变成 N² 条，
// 而读者只需要一个能复现的例子；剩下的信息在 detail 里说清"还有几对"。

import { diffDimensions, headerValue, primaryKey, redundantVaryFields, varyCovers } from './keys.mjs';

export function groupByPrimary(entries, level = 'loose') {
  const map = new Map();
  for (const e of entries) {
    if (!e.hasResponse) continue;
    const k = primaryKey(e, level);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(e);
  }
  return map;
}

function varyText(v) {
  if (v.star) return '*';
  return v.fields.length === 0 ? '(无)' : v.fields.join(', ');
}

export function analyzeGroup(key, group) {
  const out = {
    key,
    size: group.length,
    collision: null,
    covered: null,
    varyInconsistent: null,
    overKeyed: [],
    allSame: false,
    pairs: 0,
    // cookie 变了、响应也变了的那一对。只做观测，不判 Vary 有没有列 Cookie ——
    // 那是 analyze 层的事（KP031 要求"Vary 未覆盖 cookie 且响应可共享缓存"两个条件）。
    cookieDiffering: null,
  };
  if (group.length < 2) return out;

  // Vary 声明不一致：缓存行为取决于"先存了哪一条"，这本身就是不确定的。
  for (let i = 0; i < group.length; i += 1) {
    for (let j = i + 1; j < group.length; j += 1) {
      const va = group[i].vary;
      const vb = group[j].vary;
      if (va.star !== vb.star || va.fields.join(',') !== vb.fields.join(',')) {
        out.varyInconsistent = { a: group[i], b: group[j], va: varyText(va), vb: varyText(vb) };
        break;
      }
    }
    if (out.varyInconsistent) break;
  }

  const differing = [];
  for (let i = 0; i < group.length; i += 1) {
    for (let j = i + 1; j < group.length; j += 1) {
      const a = group[i];
      const b = group[j];
      out.pairs += 1;
      if (a.signature === b.signature) continue;
      differing.push([a, b]);
      if (out.cookieDiffering === null && headerValue(a, 'cookie') !== headerValue(b, 'cookie')) {
        out.cookieDiffering = { a, b };
      }
      if (out.collision === null && !varyCovers(a, b)) {
        out.collision = { a, b, dims: diffDimensions(a, b) };
      } else if (out.covered === null && varyCovers(a, b)) {
        const fields = a.vary.star ? ['*'] : a.vary.fields.filter((f) => headerValue(a, f) !== headerValue(b, f));
        out.covered = { a, b, fields };
      }
    }
  }

  out.allSame = differing.length === 0;

  // 过细：某个 Vary 字段在这一组的所有请求里取值都一样。
  if (out.covered === null && out.collision === null) {
    for (const f of group[0].vary.fields) {
      const values = new Set(group.map((e) => headerValue(e, f)));
      if (values.size === 1) out.overKeyed.push(f);
    }
  } else if (out.collision === null) {
    // 有覆盖也有差异：用第一对差异来判冗余。
    const [a, b] = differing[0];
    for (const f of redundantVaryFields(a, b)) out.overKeyed.push(f);
  }

  return out;
}
