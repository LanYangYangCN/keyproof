// Vary / Cache-Control 的解析与"可缓存性"判定。纯叶子。
//
// 两件事容易搞混，这里分开：
//   - **可缓存性**（cacheable）：这条响应能不能被存下来。由 Cache-Control 决定。
//   - **可复用性**（reusable）：存下来之后能不能给另一个请求用。由 Vary 决定。
//
// 缓存键的健全性只跟第二件有关：`Vary` 列的字段就是**次键**。
// 但第一件决定"串味有没有后果" —— 一条 no-store 的响应即使 Vary 漏了，也串不到别人。
// 所以两条判据必须一起看，这正是 KP030 那条交点的由来。

const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function splitDirectives(text) {
  // 逗号分隔，但不切引号内的逗号（`private="Set-Cookie"`）。
  const out = [];
  let cur = '';
  let quoted = false;
  for (const ch of String(text ?? '')) {
    if (ch === '"') quoted = !quoted;
    if (ch === ',' && !quoted) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim() !== '') out.push(cur);
  return out.map((s) => s.trim()).filter((s) => s !== '');
}

// RFC 9110 §12.5.5：`Vary: *` 表示"这个响应不能被复用给任何其他请求"。
export function parseVary(value) {
  const fields = [];
  const problems = [];
  const raw = String(value ?? '');
  if (raw.trim() === '') return { star: false, fields, problems, raw };

  let star = false;
  for (const item of raw.split(',')) {
    const name = item.trim();
    if (name === '') {
      problems.push({ code: 'empty-item' });
      continue;
    }
    if (name === '*') {
      star = true;
      continue;
    }
    if (!TOKEN.test(name)) {
      problems.push({ code: 'not-a-token', name });
      continue;
    }
    const lower = name.toLowerCase();
    if (name !== lower) problems.push({ code: 'not-lowercase', name });
    if (fields.includes(lower)) problems.push({ code: 'duplicate', name: lower });
    else fields.push(lower);
  }
  return { star, fields, problems, raw };
}

export function parseCacheControl(value) {
  const out = {
    noStore: false,
    noCache: false,
    private: false,
    privateFields: [],
    public: false,
    maxAge: null,
    sMaxAge: null,
    immutable: false,
    mustRevalidate: false,
    staleWhileRevalidate: null,
    invalid: [],
  };
  const raw = String(value ?? '');
  if (raw.trim() === '') return out;

  for (const dir of splitDirectives(raw)) {
    const i = dir.indexOf('=');
    const name = (i === -1 ? dir : dir.slice(0, i)).trim().toLowerCase();
    let arg = i === -1 ? null : dir.slice(i + 1).trim();
    if (arg !== null && arg.startsWith('"') && arg.endsWith('"')) arg = arg.slice(1, -1);

    if (name === 'no-store') out.noStore = true;
    else if (name === 'no-cache') out.noCache = true;
    else if (name === 'private') {
      out.private = true;
      if (arg !== null && arg !== '') out.privateFields = arg.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    } else if (name === 'public') out.public = true;
    else if (name === 'immutable') out.immutable = true;
    else if (name === 'must-revalidate') out.mustRevalidate = true;
    else if (name === 'max-age' || name === 's-maxage' || name === 'stale-while-revalidate') {
      if (arg === null || !/^\d+$/.test(arg)) {
        out.invalid.push({ name, arg });
        continue;
      }
      const n = Number(arg);
      if (name === 'max-age') out.maxAge = n;
      else if (name === 's-maxage') out.sMaxAge = n;
      else out.staleWhileRevalidate = n;
    }
  }
  return out;
}

// 共享缓存（CDN / 反向代理）会不会存这条响应。
export function cacheability(cc, vary, status) {
  if (status === 206 || status === 304) return { kind: 'unknown', reason: `${status} 是部分/协商响应，可复用性取决于原响应` };
  if (cc.noStore) return { kind: 'uncacheable', reason: 'Cache-Control: no-store' };
  if (vary.star) return { kind: 'uncacheable', reason: 'Vary: * 表示不能被任何其他请求复用' };
  if (cc.private) return { kind: 'private', reason: 'Cache-Control: private（只允许浏览器缓存）' };
  if (cc.sMaxAge !== null) return { kind: 'shared', reason: `s-maxage=${cc.sMaxAge}` };
  if (cc.public) return { kind: 'shared', reason: 'Cache-Control: public' };
  if (cc.maxAge !== null) {
    // max-age 对共享缓存同样有效，但 private 缺失时它只是一个上界，不是"允许共享"。
    return { kind: 'unknown', reason: `只有 max-age=${cc.maxAge}，没有 public/s-maxage，共享缓存是否存储取决于实现` };
  }
  return { kind: 'unknown', reason: '没有任何显式缓存指令' };
}

// 同一份 Cache-Control 里两句话互相否定。这类矛盾最难发现，因为两句话都"看起来对"。
export function contradictions(cc, vary) {
  const out = [];
  if (cc.noStore && cc.public) out.push({ code: 'no-store-and-public' });
  if (cc.noStore && cc.sMaxAge !== null) out.push({ code: 'no-store-and-s-maxage' });
  if (cc.private && cc.public) out.push({ code: 'private-and-public' });
  if (cc.private && cc.sMaxAge !== null) out.push({ code: 'private-and-s-maxage' });
  if (vary.star && (cc.maxAge !== null || cc.sMaxAge !== null)) out.push({ code: 'vary-star-and-max-age' });
  return out;
}
