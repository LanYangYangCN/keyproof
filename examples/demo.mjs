// demo：八个场景，把"一句话判据"的两个实例各走一遍，每个断言都落到绝对值。
//
// 断言不用"非空 / length>0"：那种断言在输出变成一句废话时仍然通过。
// 每个场景都断言到枚举值（refuted / proven / unknown / none）与具体 code 列表。

import { analyze, exitCodeOf, normalizeRecording, verdictOf } from '../src/index.mjs';

let checked = 0;

function eq(actual, expected, label) {
  checked += 1;
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}：期望 ${e}，实际 ${a}`);
}

function run(list, opts) {
  return analyze(normalizeRecording({ entries: list }), opts);
}

const codes = (r) => r.findings.map((f) => f.code);

const SCENARIOS = [
  {
    title: 'Vary 漏了真正改变了响应的维度',
    note: '同一个 URL、只有 accept-language 不同、响应也不同，而响应没有 Vary —— 缓存必然串味。',
    list: [
      { method: 'GET', url: 'https://app.example.com/items', headers: { 'accept-language': 'en' }, response: { status: 200, headers: {} }, body: 'en' },
      { method: 'GET', url: 'https://app.example.com/items', headers: { 'accept-language': 'zh' }, response: { status: 200, headers: {} }, body: 'zh' },
    ],
    check(r) {
      eq(r.stats.keySoundness, 'refuted', '缓存键应被证伪');
      eq(codes(r), ['KP001'], '只应报 KP001');
    },
  },
  {
    title: 'Vary 覆盖了那个维度',
    note: '同样的两条请求，加上 Vary: accept-language 之后就是健全的 —— 键把变化接住了。',
    list: [
      { method: 'GET', url: 'https://app.example.com/items', headers: { 'accept-language': 'en' }, response: { status: 200, headers: { vary: 'accept-language' } }, body: 'en' },
      { method: 'GET', url: 'https://app.example.com/items', headers: { 'accept-language': 'zh' }, response: { status: 200, headers: { vary: 'accept-language' } }, body: 'zh' },
    ],
    check(r) {
      eq(r.stats.keySoundness, 'proven', '缓存键应未被证伪');
      eq(codes(r), [], '不应有任何 finding');
    },
  },
  {
    title: '响应全部相同 —— 这不是"健全"，是"没有证据"',
    note: '两次请求拿到一模一样的内容，什么维度在起作用无从判断。真空通过必须落成 unknown。',
    list: [
      { method: 'GET', url: 'https://app.example.com/health', response: { status: 200, headers: {} }, body: 'ok' },
      { method: 'GET', url: 'https://app.example.com/health', response: { status: 200, headers: {} }, body: 'ok' },
    ],
    check(r) {
      eq(r.stats.keySoundness, 'unknown', '缓存键应不可判');
      eq(codes(r), ['KP008'], '只应报 KP008');
      eq(exitCodeOf(verdictOf(r.findings)), 0, '只有普通提示时退出码应为 0');
    },
  },
  {
    title: 'Partitioned 缺 Secure —— 分区键根本不存在',
    note: '浏览器会整条拒收这条 Set-Cookie，所以"分区"这件事没有发生。',
    list: [
      { method: 'GET', url: 'https://cdn.example.net/seg', headers: { 'sec-fetch-site': 'cross-site', origin: 'https://app.example.com' }, response: { status: 200, headers: { 'set-cookie': 'seg=1; Partitioned; Path=/' } }, body: 'A' },
    ],
    check(r) {
      eq(r.stats.partitionSoundness, 'refuted', '分区键应被证伪');
      // 单条录制没有可比对象，所以 KP041 也在 —— 弃权与证伪可以同时成立。
      eq(codes(r), ['KP020', 'KP041'], '应按位置报出两条');
    },
  },
  {
    title: '同名 cookie 两种版本并存 —— 分区白做',
    note: '同一个请求会同时带上分区与非分区两条同名 cookie，服务端取第一个，分区等于没加。',
    list: [
      { method: 'GET', url: 'https://app.example.com/a', response: { status: 200, headers: { 'set-cookie': 'sid=a; Partitioned; Secure; Path=/' } }, body: 'A' },
      { method: 'GET', url: 'https://app.example.com/b', response: { status: 200, headers: { 'set-cookie': 'sid=b; Path=/' } }, body: 'B' },
    ],
    check(r) {
      eq(r.stats.partitionSoundness, 'refuted', '分区键应被证伪');
      // 两条都没带 sec-fetch-site，顶层站点各自判不出来 → 两条 KP040。
      eq(codes(r), ['KP021', 'KP040', 'KP040', 'KP041'], '应按位置报出四条');
    },
  },
  {
    title: '共享缓存里带 Set-Cookie',
    note: '缓存键里没有用户维度，这条响应连同它的 cookie 会被原样发给下一个请求方。',
    list: [
      { method: 'GET', url: 'https://app.example.com/me', headers: { 'sec-fetch-site': 'same-origin' }, response: { status: 200, headers: { 'cache-control': 's-maxage=60', 'set-cookie': 'sid=abc; Path=/' } }, body: 'A' },
    ],
    check(r) {
      eq(codes(r), ['KP030', 'KP041'], '应按位置报出两条');
      eq(r.stats.cacheability.shared, 1, '应有 1 条可共享缓存');
    },
  },
  {
    title: 'Cookie 是个性化维度，而 Vary 没列它',
    note: '两次请求 Cookie 不同、响应也不同，响应又能被共享缓存存下来 —— 这是 KP031 的完整故事。',
    list: [
      { method: 'GET', url: 'https://app.example.com/me', headers: { cookie: 'sid=a' }, response: { status: 200, headers: { 'cache-control': 's-maxage=60' } }, body: 'A' },
      { method: 'GET', url: 'https://app.example.com/me', headers: { cookie: 'sid=b' }, response: { status: 200, headers: { 'cache-control': 's-maxage=60' } }, body: 'B' },
    ],
    check(r) {
      eq(r.stats.keySoundness, 'refuted', '缓存键应被证伪');
      // 只有 Cookie 不同的碰撞由 KP031 说明，KP001 让位 —— 同一对不报两条。
      eq(codes(r), ['KP031'], '只应报 KP031');
    },
  },
  {
    title: '两套主键实现不一致 —— 弃权，而不是挑一个看起来对的',
    note: 'URL 里有裸空格：主实现保留原样，WHATWG 序列化器编码成 %20。键本身不确定。',
    list: [
      { method: 'GET', url: 'https://app.example.com/a b', response: { status: 200, headers: {} }, body: 'A' },
      { method: 'GET', url: 'https://app.example.com/a b', response: { status: 200, headers: {} }, body: 'A' },
    ],
    check(r) {
      eq(r.stats.keySoundness, 'unknown', '键不确定时不能说"未观测到反例"');
      eq(codes(r), ['KP008', 'KP043', 'KP043'], '应报一条 KP008 与两条 KP043');
      eq(exitCodeOf(verdictOf(r.findings)), 3, '证据不足应退 3');
    },
  },
];

const lines = [`keyproof demo · ${SCENARIOS.length} 个场景`, ''];

SCENARIOS.forEach((s, i) => {
  const r = run(s.list);
  s.check(r);
  lines.push(`[${i + 1}] ${s.title}`);
  lines.push(`    ${s.note}`);
  lines.push(`    缓存键=${r.stats.keySoundness} 分区键=${r.stats.partitionSoundness} 退出码=${exitCodeOf(verdictOf(r.findings))}`);
  lines.push(`    findings: ${codes(r).length === 0 ? '（无）' : codes(r).join(', ')}`);
  lines.push('    ok');
  lines.push('');
});

lines.push(`全部通过（${checked} 项断言，${SCENARIOS.length} 个场景）`);
lines.push('退出码 0');
process.stdout.write(`${lines.join('\n')}\n`);
