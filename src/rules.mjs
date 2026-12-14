// 规则表。每条规则都必须有一个"真的能让它触发"的见证：fixture（录制文件）或 mutation（变异编号）。
// scripts/check-rules-sync.mjs 会把每个 fixture 实跑一遍，断言这个 code 真的出现在输出里。
//
// 编号分段（sync 会核连续性）：
//   KP001–KP019  缓存键：主键（URL）、次键（Vary）、可缓存性声明
//   KP020–KP029  分区键：CHIPS
//   KP030–KP039  两把键的交点：共享缓存 × 个性化状态
//   KP040–KP049  证据层：四种弃权

export const RULES = [
  {
    code: 'KP001',
    severity: 'error',
    title: '键碰撞：主键与全部次键都相同，响应却不同',
    when: '同一 (method, URI) 上两次响应不同，而 Vary 列出的每个字段在两次请求里取值相同',
    witness: { kind: 'fixture', file: 'examples/vary-missing.json' },
  },
  {
    code: 'KP002',
    severity: 'error',
    title: '同一 URI 的 Vary 声明不一致',
    when: '同一主键下两条响应的 Vary 字段集合不同',
    witness: { kind: 'fixture', file: 'examples/vary-inconsistent.json' },
  },
  {
    code: 'KP003',
    severity: 'error',
    title: 'Cache-Control 自相矛盾',
    when: 'no-store 与 public/s-maxage 并存，或 private 与 public/s-maxage 并存',
    witness: { kind: 'fixture', file: 'examples/cc-contradiction.json' },
  },
  {
    code: 'KP004',
    severity: 'warning',
    title: 'Vary 字段名不规范',
    when: 'Vary 里有重复字段、非小写字段、不是 token 的字段，或空项',
    witness: { kind: 'fixture', file: 'examples/vary-malformed.json' },
  },
  {
    code: 'KP005',
    severity: 'error',
    title: '规范化等价的 URL 拿到了不同响应',
    when: '两条 URL 在宽松规范化后仍不同、但解码后相同（`%2F` 与 `/`），响应却不同 —— 先解码再比较的实现会把它们合并',
    witness: { kind: 'fixture', file: 'examples/equiv-differs.json' },
  },
  {
    code: 'KP006',
    severity: 'warning',
    title: '易被合并的 URL 拿到了不同响应',
    when: '两条 URL 只差尾斜杠、query 参数顺序或 path 大小写，响应却不同（多数 CDN 会合并）',
    witness: { kind: 'fixture', file: 'examples/slash-differs.json' },
  },
  {
    code: 'KP007',
    severity: 'warning',
    title: 'URL 里有非法的百分号转义',
    when: '% 后面不是两位十六进制，不同实现的键会算出不同结果',
    witness: { kind: 'fixture', file: 'examples/bad-percent.json' },
  },
  {
    code: 'KP008',
    severity: 'info',
    title: '同一主键的多次响应完全一致（未观测到碰撞）',
    when: '同一 (method, URI) 出现 ≥2 次，响应签名全部相同',
    witness: { kind: 'fixture', file: 'examples/stable.json' },
  },
  {
    code: 'KP009',
    severity: 'error',
    title: '不可缓存的方法声明了缓存时长',
    when: 'POST/PUT/PATCH/DELETE 等方法的响应带 max-age 或 s-maxage',
    witness: { kind: 'fixture', file: 'examples/post-maxage.json' },
  },
  {
    code: 'KP010',
    severity: 'warning',
    title: 'Vary 列了从未变过的字段（过细，白丢命中率）',
    when: '同一主键下的多次请求里，某个 Vary 字段取值始终相同',
    witness: { kind: 'fixture', file: 'examples/vary-redundant.json' },
  },
  {
    code: 'KP011',
    severity: 'info',
    title: '有 Age 头但没有任何显式缓存时长',
    when: '响应带 Age，但 Cache-Control 里没有 max-age / s-maxage',
    witness: { kind: 'fixture', file: 'examples/age-no-maxage.json' },
  },
  {
    code: 'KP020',
    severity: 'error',
    title: 'Partitioned 缺少 Secure（整条被拒收）',
    when: 'Set-Cookie 带 Partitioned 但没有 Secure',
    witness: { kind: 'fixture', file: 'examples/chips-no-secure.json' },
  },
  {
    code: 'KP021',
    severity: 'error',
    title: '同名 cookie 同时存在分区与非分区形式',
    when: '同一个 cookie 名在录制里既有 Partitioned 版本又有非 Partitioned 版本',
    witness: { kind: 'fixture', file: 'examples/chips-mixed.json' },
  },
  {
    code: 'KP022',
    severity: 'warning',
    title: '分区 cookie 带了 Domain（作用域比分区宽）',
    when: 'Partitioned 与 Domain 属性同时出现',
    witness: { kind: 'fixture', file: 'examples/chips-domain.json' },
  },
  {
    code: 'KP023',
    severity: 'warning',
    title: 'Partitioned 只出现在同站上下文里（分区没有实际用途）',
    when: '带 Partitioned 的 cookie 全部设置在顶层站点 == 请求主机站点的上下文',
    witness: { kind: 'fixture', file: 'examples/chips-first-party.json' },
  },
  {
    code: 'KP024',
    severity: 'info',
    title: '跨站上下文的 cookie 没有加 Partitioned',
    when: '在 sec-fetch-site: cross-site 的响应里设置 cookie，但没有 Partitioned',
    witness: { kind: 'fixture', file: 'examples/chips-third-party.json' },
  },
  {
    code: 'KP030',
    severity: 'error',
    title: '共享可缓存的响应里带 Set-Cookie',
    when: '可缓存性为 shared，而响应有 Set-Cookie —— 缓存键不含用户维度，cookie 会被发给别人',
    witness: { kind: 'fixture', file: 'examples/shared-set-cookie.json' },
  },
  {
    code: 'KP031',
    severity: 'error',
    title: '个性化响应被共享缓存：Cookie 变了但 Vary 没列 Cookie',
    when: '两次请求的 Cookie 不同、响应不同、Vary 未覆盖 cookie，且响应可共享缓存',
    witness: { kind: 'fixture', file: 'examples/vary-cookie-missing.json' },
  },
  {
    code: 'KP032',
    severity: 'warning',
    title: '分区 cookie 落在共享缓存上（分区被缓存抹平）',
    when: '可缓存性为 shared，而响应设置了 Partitioned cookie',
    witness: { kind: 'fixture', file: 'examples/shared-partitioned.json' },
  },
  {
    code: 'KP033',
    severity: 'warning',
    title: 'Vary: Cookie 与 s-maxage 并存',
    when: 'Vary 覆盖 cookie，同时又声明了 s-maxage',
    witness: { kind: 'fixture', file: 'examples/vary-cookie-smaxage.json' },
  },
  {
    code: 'KP040',
    severity: 'info',
    title: '顶层站点无法判定（弃权）',
    when: '跨站请求缺 Origin/Referer，或 Origin 是另一台主机但没有 sec-fetch-site',
    witness: { kind: 'fixture', file: 'examples/top-level-unknown.json' },
  },
  {
    code: 'KP041',
    severity: 'info',
    title: '没有任何主键出现两次，键健全性整体不可判（弃权）',
    when: '录制里每个 (method, URI) 都只出现一次',
    witness: { kind: 'fixture', file: 'examples/single-request.json' },
  },
  {
    code: 'KP042',
    severity: 'info',
    title: '响应缺失，无法参与键判定（弃权）',
    when: '某条 entry 的 response 缺失或 status 为 0',
    witness: { kind: 'fixture', file: 'examples/no-response.json' },
  },
  {
    code: 'KP043',
    severity: 'info',
    title: '两套键实现结论不一致（弃权）',
    when: '主实现与第二实现算出的主键（规范化 URL）不同',
    witness: { kind: 'fixture', file: 'examples/url-space.json' },
  },
];

export const RULE_BY_CODE = new Map(RULES.map((r) => [r.code, r]));

export const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 };

export const SEVERITY_LABEL = { error: '错误', warning: '警告', info: '提示' };

// 排序：先按条目位置（第一个问题的位置就是归因），再按严重度，最后按编号。
// 没有条目位置的全局问题排在最后 —— 它们是"整份录制"的结论，不是某一条的问题。
export function sortFindings(findings) {
  return [...findings].sort((a, b) => {
    const ea = a.entry === undefined || a.entry === null ? Number.MAX_SAFE_INTEGER : a.entry;
    const eb = b.entry === undefined || b.entry === null ? Number.MAX_SAFE_INTEGER : b.entry;
    if (ea !== eb) return ea - eb;
    const sa = SEVERITY_ORDER[a.severity] ?? 9;
    const sb = SEVERITY_ORDER[b.severity] ?? 9;
    if (sa !== sb) return sa - sb;
    return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
  });
}
