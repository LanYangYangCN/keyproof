// 变异测试。每个变异必须让**预期的那条断言**变红 —— 不是"随便红一处"。
//
// 三条规矩，都是踩出来的：
//   1. 先断言基线全绿。基线不绿时变异结果没有意义（铁律 10）。
//   2. 断言红在预期那一行。只看"有 fail"会漏掉"变异选错、红了别处"（铁律 27）。
//   3. 恢复后逐字节比对。光靠 finally 不够 —— 进程被 kill 时文件会留在变异状态（铁律 32）。
//
// 互斥锁：同一时刻只允许一个变异进程，否则两个进程互相覆盖源码，红绿全是噪声。

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const TEST = join(ROOT, 'test');
const LOCK = join(ROOT, 'scripts', '.mutate.lock');

const MUTATIONS = [
  {
    id: 'M01',
    file: 'src/keys.mjs',
    find: 'if (vary.fields.length === 0) return false;',
    replace: 'if (vary.fields.length === 0) return true;',
    why: '把"Vary 为空 = 没覆盖"改成"覆盖一切"',
    expect: '键碰撞 → 缓存键被证伪',
  },
  {
    id: 'M02',
    file: 'src/keys.mjs',
    find: "const ABSENT = '\\u0000absent';",
    replace: "const ABSENT = '';",
    why: '让缺失的请求头与"存在但为空"算出同一个次键',
    expect: '缺失的 Vary 字段与"存在但为空"必须算出不同的次键',
  },
  {
    id: 'M03',
    file: 'src/vary.mjs',
    find: "if (vary.star) return { kind: 'uncacheable', reason: 'Vary: * 表示不能被任何其他请求复用' };",
    replace: 'if (false) return { kind: \'uncacheable\', reason: \'Vary: * 表示不能被任何其他请求复用\' };',
    why: '不再把 Vary:* 当不可缓存',
    expect: 'cacheability 的分支顺序',
  },
  {
    id: 'M04',
    file: 'src/observe.mjs',
    find: 'out.allSame = differing.length === 0;',
    replace: 'out.allSame = true;',
    why: '把"响应全相同"判成恒真，于是每个有差异的组都会冒出 KP008',
    expect: '差异被 Vary 覆盖',
  },
  {
    id: 'M05',
    file: 'src/analyze.mjs',
    find: '} else if (!coveredAny) {',
    replace: '} else if (false) {',
    why: '让"响应全部相同"落进 proven（真空通过）',
    expect: '响应全部相同 → unknown',
  },
  {
    id: 'M06',
    file: 'src/analyze.mjs',
    find: 'if (multiGroups.length === 0 && !refutedSoFar) {',
    replace: 'if (multiGroups.length === 0) {',
    why: '键已被证伪时仍然说"整体不可判"',
    expect: 'KP005 出现时不再说',
  },
  {
    id: 'M07',
    file: 'src/chips.mjs',
    find: 'if (a.partitioned && !a.secure) {',
    replace: 'if (a.partitioned) {',
    why: '只要是分区 cookie 就报"缺 Secure"',
    expect: 'KP020 不误报带 Secure 的 Partitioned',
  },
  {
    id: 'M08',
    file: 'src/chips.mjs',
    find: 'const off = recs.filter((r) => !r.cookie.attrs.partitioned);',
    replace: 'const off = recs.filter((r) => r.cookie.attrs.partitioned);',
    why: '把"非分区版本"也按分区过滤，于是两个计数错位（KP021 的 detail 会数错）',
    expect: 'KP021',
  },
  {
    id: 'M09',
    file: 'src/site.mjs',
    find: 'if (MULTI_SUFFIX.has(lastTwo)) {',
    replace: 'if (false) {',
    why: '不再识别多标签公共后缀（co.uk 被当成普通域）',
    expect: 'siteOf 取 eTLD+1',
  },
  {
    id: 'M10',
    file: 'src/url.mjs',
    find: 'return String(s ?? \'\').replace(/%([0-9A-Fa-f]{2})/g, (_, hex) => `%${hex.toUpperCase()}`);',
    replace: 'return String(s ?? \'\').replace(/%([0-9A-Fa-f]{2})/g, (_, hex) => `%${hex.toLowerCase()}`);',
    why: '百分号转义改成小写，%2F 与 %2f 不再合并',
    expect: 'normalizePercent',
  },
  {
    id: 'M11',
    file: 'src/verdict.mjs',
    find: "if (findings.some((f) => ABSTAIN_CODES.has(f.code))) return 'abstained';",
    replace: 'if (false) return \'abstained\';',
    why: '把弃权折叠进"只有提示"（退出码从 3 变成 0）',
    expect: '证据不足：退出码 3',
  },
  {
    id: 'M12',
    file: 'src/crosscheck.mjs',
    find: 'if (main === alt) continue;',
    replace: 'if (main !== alt) continue;',
    why: '把互证的比对方向反过来：一致的报不一致，不一致的漏掉',
    expect: '互证一致的 URL 不产生任何 mismatch',
  },
];

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function fail(message) {
  process.stdout.write(`${message}\n`);
  process.exitCode = 1;
}

if (existsSync(LOCK)) {
  fail(`已有变异进程在跑（${LOCK} 存在）。若确认没有别的进程，先删除该锁再重试。`);
  process.exit();
}

const testFiles = readdirSync(TEST)
  .filter((f) => f.endsWith('.test.mjs'))
  .map((f) => join(TEST, f))
  .sort();

if (testFiles.length === 0) {
  fail('test/ 下没有任何 *.test.mjs，变异无从判断');
  process.exit();
}

const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;

function runTests() {
  const r = spawnSync(process.execPath, ['--test', ...testFiles], { encoding: 'utf8', env, timeout: 120000 });
  return { out: `${r.stdout ?? ''}${r.stderr ?? ''}`, status: r.status };
}

// 启动快照：所有 src 文件的原文与哈希。恢复后要逐字节对回这里。
const snapshot = new Map();
for (const f of readdirSync(SRC).filter((x) => x.endsWith('.mjs'))) {
  const text = readFileSync(join(SRC, f), 'utf8');
  snapshot.set(f, { text, hash: sha256(text) });
}

writeFileSync(LOCK, `${process.pid}\n`, 'utf8');

const lines = [];
lines.push(`变异测试 · ${MUTATIONS.length} 个变异 · ${testFiles.length} 个测试文件`);
lines.push('');

const baseline = runTests();
const baselinePass = /# fail 0/.test(baseline.out) && baseline.status === 0;
if (!baselinePass) {
  unlinkSync(LOCK);
  const tail = baseline.out.trimEnd().split('\n').slice(-12).join('\n');
  fail(`基线不是全绿，变异结果没有意义。测试输出尾部：\n${tail}\n退出码 1`);
  process.exit();
}
lines.push('  基线全绿（# fail 0）');
lines.push('');

let killed = 0;
const survivors = [];

for (const m of MUTATIONS) {
  const abs = join(ROOT, m.file);
  const original = snapshot.get(m.file.replace(/^src\//, ''));
  if (!original) {
    survivors.push(`${m.id} 跳过：${m.file} 不在快照里`);
    continue;
  }

  const occurrences = original.text.split(m.find).length - 1;
  if (occurrences !== 1) {
    // 变异选错（find 不唯一或不匹配）时，后面的红绿都不可信 —— 直接算失败。
    survivors.push(`${m.id} 变异无法应用：find 在 ${m.file} 里出现 ${occurrences} 次（应为 1 次）`);
    continue;
  }

  const mutated = original.text.replace(m.find, m.replace);
  writeFileSync(abs, mutated, 'utf8');

  let result;
  try {
    result = runTests();
  } finally {
    writeFileSync(abs, original.text, 'utf8');
  }

  const restored = readFileSync(abs, 'utf8');
  if (sha256(restored) !== original.hash) {
    fail(`${m.id} 恢复后与快照不一致：${m.file} 已被改动，请用 git checkout 恢复`);
    process.exit();
  }

  const failedLines = result.out.split('\n').filter((l) => /^not ok \d+ - /.test(l));
  const hit = failedLines.some((l) => l.includes(m.expect));

  if (hit) {
    killed += 1;
    lines.push(`  killed   ${m.id}  ${m.why}`);
    lines.push(`           → ${failedLines.find((l) => l.includes(m.expect)).trim()}`);
  } else if (failedLines.length === 0) {
    survivors.push(`${m.id} 存活：${m.why} —— 没有断言发现它`);
  } else {
    survivors.push(
      `${m.id} 红了但不在预期那一行：${m.why}\n` +
        `           期望包含「${m.expect}」，实际红的是：${failedLines.map((l) => l.replace(/^not ok \d+ - /, '')).join(' / ')}`,
    );
  }
}

// 结束前逐字节核对全部 src：任何一个文件偏离快照都说明恢复没做干净。
const drift = [];
for (const [f, s] of snapshot) {
  const now = readFileSync(join(SRC, f), 'utf8');
  if (sha256(now) !== s.hash) drift.push(f);
}
unlinkSync(LOCK);

lines.push('');
if (drift.length > 0) {
  lines.push(`源码在变异过程中被改动且未恢复：${drift.join(', ')}`);
  lines.push('退出码 1');
  process.stdout.write(`${lines.join('\n')}\n`);
  process.exitCode = 1;
} else if (survivors.length > 0) {
  lines.push(`存活的变异（${survivors.length} 个）`);
  for (const s of survivors) lines.push(`  - ${s}`);
  lines.push('');
  lines.push(`${killed}/${MUTATIONS.length} 个变异被杀死`);
  lines.push('退出码 1');
  process.stdout.write(`${lines.join('\n')}\n`);
  process.exitCode = 1;
} else {
  lines.push(`${killed}/${MUTATIONS.length} 个变异全部被杀死，源码逐字节恢复`);
  lines.push('退出码 0');
  process.stdout.write(`${lines.join('\n')}\n`);
  process.exitCode = 0;
}
