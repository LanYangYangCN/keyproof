// 对账：规则表 ↔ 发射点 ↔ 见证 ↔ 导出，一次性查完，只输出一个问题列表。
//
// 分开打印"规则表的问题"和"实现的问题"是不行的 —— 那等于查得出、看不见：
// 读者只看到一屏绿，而真正的问题在另一屏。（铁律 2）
//
// 每一项都必须是**可执行的核对**，不是"读一遍觉得对"：
//   - 见证不是"文件存在"，而是"把这个 fixture 实跑一遍，它承诺的 code 真的出现在输出里"。
//   - 发射点不是"grep 到了字符串"，而是"src 里除了规则表自己，真的有人发这个 code"。

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { RULES } from '../src/rules.mjs';
import { ABSTAIN_CODES } from '../src/verdict.mjs';
import { VERSION } from '../src/report.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const EXAMPLES = join(ROOT, 'examples');
const BIN = join(ROOT, 'bin', 'keyproof.mjs');

const problems = [];
const results = [];

function record(name, fn) {
  const before = problems.length;
  try {
    fn();
  } catch (err) {
    problems.push(`${name}：${err.message}`);
  }
  results.push({ name, ok: problems.length === before });
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function readSrc(file) {
  return readFileSync(join(SRC, file), 'utf8');
}

const srcFiles = readdirSync(SRC).filter((f) => f.endsWith('.mjs'));
const srcText = new Map(srcFiles.map((f) => [f, readSrc(f)]));

// ── 1. 编号唯一 ────────────────────────────────────────────────────────
record('规则编号唯一', () => {
  const seen = new Set();
  for (const r of RULES) {
    assert(!seen.has(r.code), `编号重复：${r.code}`);
    seen.add(r.code);
  }
});

// ── 2. 编号落在四段之内，且段内连续 ────────────────────────────────────
record('编号分段与连续性', () => {
  const SEGMENTS = [
    { name: '缓存键', from: 1, to: 19 },
    { name: '分区键', from: 20, to: 29 },
    { name: '两把键的交点', from: 30, to: 39 },
    { name: '证据层', from: 40, to: 49 },
  ];
  const nums = RULES.map((r) => Number(r.code.slice(2))).sort((a, b) => a - b);
  for (const n of nums) {
    const seg = SEGMENTS.find((s) => n >= s.from && n <= s.to);
    assert(seg, `${`KP${String(n).padStart(3, '0')}`} 不在任何分段里（1–49）`);
  }
  for (const seg of SEGMENTS) {
    const inSeg = nums.filter((n) => n >= seg.from && n <= seg.to);
    if (inSeg.length === 0) continue;
    for (let n = inSeg[0]; n <= inSeg[inSeg.length - 1]; n += 1) {
      assert(inSeg.includes(n), `${seg.name}段缺号：KP${String(n).padStart(3, '0')}`);
    }
  }
});

// ── 3. 严重度是三个枚举值之一 ──────────────────────────────────────────
record('严重度取值', () => {
  for (const r of RULES) {
    assert(['error', 'warning', 'info'].includes(r.severity), `${r.code} 的 severity 非法：${r.severity}`);
  }
});

// ── 4. 每条规则都有见证，且 fixture 文件真的存在 ────────────────────────
record('见证声明', () => {
  for (const r of RULES) {
    assert(r.witness && r.witness.kind, `${r.code} 没有 witness`);
    if (r.witness.kind === 'fixture') {
      const p = join(ROOT, r.witness.file);
      assert(existsSync(p), `${r.code} 的见证文件不存在：${r.witness.file}`);
    } else if (r.witness.kind === 'mutation') {
      assert(/^M\d{2}$/.test(r.witness.id), `${r.code} 的变异编号不合法：${r.witness.id}`);
    } else {
      throw new Error(`${r.code} 的 witness.kind 不认识：${r.witness.kind}`);
    }
  }
});

// ── 5. 实跑每个 fixture：承诺的 code 必须出现在输出里 ───────────────────
const fixtureCodes = new Map();
record('见证实跑：承诺的 code 真的出现', () => {
  for (const r of RULES) {
    if (r.witness.kind !== 'fixture') continue;
    const file = join(ROOT, r.witness.file);
    const out = spawnSync(process.execPath, [BIN, file], { encoding: 'utf8' });
    assert(out.error === undefined, `${r.witness.file} 无法执行：${out.error && out.error.message}`);
    const text = String(out.stdout ?? '');
    const seen = [...text.matchAll(/^ {2}(KP\d{3}) · /gm)].map((m) => m[1]);
    fixtureCodes.set(r.witness.file, seen);
    assert(
      seen.includes(r.code),
      `${r.witness.file} 实跑后没有发射 ${r.code}（实际发射：${seen.length === 0 ? '无' : [...new Set(seen)].join(', ')}）`,
    );
  }
});

// ── 6. 反向：fixture 发射的每个 code 都必须有规则定义 ──────────────────
record('见证实跑：没有未定义的 code', () => {
  const known = new Set(RULES.map((r) => r.code));
  for (const [file, codes] of fixtureCodes) {
    for (const c of codes) assert(known.has(c), `${file} 发射了未定义的 ${c}`);
  }
});

// ── 7. 每个 examples/*.json 都被某条规则当见证引用（没有孤儿 fixture）──
record('没有孤儿 fixture', () => {
  const referenced = new Set(RULES.filter((r) => r.witness.kind === 'fixture').map((r) => r.witness.file));
  const onDisk = readdirSync(EXAMPLES)
    .filter((f) => f.endsWith('.json'))
    .map((f) => `examples/${f}`);
  for (const f of onDisk) assert(referenced.has(f), `${f} 没有被任何规则引用`);
});

// ── 8. 每条规则在 src 里都有发射点（规则表自己不算）────────────────────
record('每条规则都有发射点', () => {
  const emitters = srcFiles.filter((f) => f !== 'rules.mjs');
  for (const r of RULES) {
    const needle = `'${r.code}'`;
    const hit = emitters.some((f) => srcText.get(f).includes(needle));
    assert(hit, `${r.code} 在 src 里没有发射点（规则表之外没有任何地方发它）`);
  }
});

// ── 9. 反向：src 里的每个 code 字面量都在规则表里 ──────────────────────
record('没有未定义的 code 字面量', () => {
  const known = new Set(RULES.map((r) => r.code));
  const emitters = srcFiles.filter((f) => f !== 'rules.mjs');
  for (const f of emitters) {
    for (const m of srcText.get(f).matchAll(/'(KP\d{3})'/g)) {
      assert(known.has(m[1]), `${f} 里出现了未定义的 ${m[1]}`);
    }
  }
});

// ── 10. 弃权码集合恰好等于 04x 段 ─────────────────────────────────────
record('弃权码集合 == 证据层分段', () => {
  const fromRules = new Set(RULES.filter((r) => Number(r.code.slice(2)) >= 40 && Number(r.code.slice(2)) <= 49).map((r) => r.code));
  assert(fromRules.size > 0, '证据层没有任何规则');
  for (const c of ABSTAIN_CODES) assert(fromRules.has(c), `ABSTAIN_CODES 里的 ${c} 不在证据层分段里`);
  for (const c of fromRules) assert(ABSTAIN_CODES.has(c), `证据层的 ${c} 没有进 ABSTAIN_CODES（它会被当成普通提示）`);
});

// ── 11. src 每个导出都被 index 收录 ───────────────────────────────────
function moduleExports(text) {
  const names = new Set();
  for (const m of text.matchAll(/export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  // `export { a, b };`（本地 re-export，没有 from）
  for (const m of text.matchAll(/export\s*\{([^}]+)\}\s*;/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop();
      if (name) names.add(name.trim());
    }
  }
  return names;
}

const indexText = readSrc('index.mjs');
const indexExports = new Set();
for (const m of indexText.matchAll(/export\s*\{([^}]+)\}\s*from/g)) {
  for (const part of m[1].split(',')) {
    const name = part.trim().split(/\s+as\s+/).pop();
    if (name) indexExports.add(name.trim());
  }
}

record('src 导出全部被 index 收录', () => {
  for (const f of srcFiles) {
    if (f === 'index.mjs') continue;
    for (const name of moduleExports(srcText.get(f))) {
      assert(indexExports.has(name), `${f} 导出的 ${name} 没有出现在 index.mjs 里`);
    }
  }
});

// ── 12. index 里没有孤儿导出 ─────────────────────────────────────────
record('index 没有孤儿导出', () => {
  const defined = new Set();
  for (const f of srcFiles) {
    if (f === 'index.mjs') continue;
    for (const name of moduleExports(srcText.get(f))) defined.add(name);
  }
  for (const name of indexExports) assert(defined.has(name), `index.mjs 导出了 ${name}，但 src 里没有定义`);
});

// ── 13. 版本号与 package.json 一致 ───────────────────────────────────
record('版本号一致', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert(pkg.version === VERSION, `package.json 是 ${pkg.version}，report.mjs 是 ${VERSION}`);
});

// ── 14. package.json 的 exports / bin 指向真实文件 ────────────────────
record('入口文件存在', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  for (const [key, rel] of Object.entries(pkg.exports ?? {})) {
    assert(existsSync(join(ROOT, rel)), `exports["${key}"] 指向的 ${rel} 不存在`);
  }
  for (const [key, rel] of Object.entries(pkg.bin ?? {})) {
    const p = join(ROOT, rel);
    assert(existsSync(p), `bin["${key}"] 指向的 ${rel} 不存在`);
    assert(readFileSync(p, 'utf8').startsWith('#!/usr/bin/env node'), `${rel} 缺少 node shebang`);
  }
});

// ── 15. 规则表每条都有 title 与 when ─────────────────────────────────
record('规则文字完整', () => {
  for (const r of RULES) {
    assert(typeof r.title === 'string' && r.title.length > 0, `${r.code} 缺 title`);
    assert(typeof r.when === 'string' && r.when.length > 0, `${r.code} 缺 when`);
  }
});

// ── 16. ARCHITECTURE 的依赖表与代码里的 import 一致 ──────────────────
// 依赖表如果不被核对，它就只是装饰 —— 而且是一份会过期、读者却会相信的装饰。
record('ARCHITECTURE 依赖表与代码一致', () => {
  const arch = readFileSync(join(ROOT, 'ARCHITECTURE.md'), 'utf8');
  const section = (arch.split('## 三、依赖分层')[1] ?? '').split('## 四、')[0];
  assert(section !== '', 'ARCHITECTURE.md 里找不到「## 三、依赖分层」这一节');

  const declared = new Map();
  for (const line of section.split('\n')) {
    const m = /^\|\s*`([\w.]+\.mjs)`\s*\|([^|]*)\|/.exec(line);
    if (!m) continue;
    declared.set(m[1], new Set([...m[2].matchAll(/`([\w.]+\.mjs)`/g)].map((x) => x[1])));
  }
  assert(declared.size === srcFiles.length, `依赖表列了 ${declared.size} 个模块，src 里有 ${srcFiles.length} 个`);

  for (const f of srcFiles) {
    if (f === 'index.mjs') continue; // index 只做 re-export，表里写的是「全部」
    const actual = new Set([...srcText.get(f).matchAll(/from '\.\/([\w.]+\.mjs)'/g)].map((m) => m[1]));
    const listed = declared.get(f);
    assert(listed, `${f} 没有出现在 ARCHITECTURE 的依赖表里`);
    for (const d of actual) assert(listed.has(d), `${f} 实际 import 了 ${d}，依赖表里没写`);
    for (const d of listed) assert(actual.has(d), `${f} 的依赖表写了 ${d}，代码里没有 import`);
  }
});

// ── 汇总：只输出一个问题列表 ─────────────────────────────────────────
const lines = [];
lines.push(`规则对账 · ${RULES.length} 条规则 · ${srcFiles.length} 个模块 · ${fixtureCodes.size} 个见证实跑`);
lines.push('');

if (problems.length === 0) {
  for (const r of results) lines.push(`  ok  ${r.name}`);
  lines.push('');
  lines.push(`${results.length}/${results.length} 项通过`);
  lines.push('退出码 0');
  process.stdout.write(`${lines.join('\n')}\n`);
  process.exitCode = 0;
} else {
  lines.push(`问题（${problems.length} 条）`);
  for (const p of problems) lines.push(`  - ${p}`);
  lines.push('');
  lines.push(`${results.filter((r) => r.ok).length}/${results.length} 项通过`);
  lines.push('退出码 1');
  process.stdout.write(`${lines.join('\n')}\n`);
  process.exitCode = 1;
}
