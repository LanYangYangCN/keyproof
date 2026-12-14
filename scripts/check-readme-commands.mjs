// README 里的每个 ```console 块都实跑一遍，逐字节比对输出。
//
// 三条规矩：
//   1. 逐字节。截断、少一行、多一个空格都算不符 —— "差不多"会在读者那里变成"跑不起来"。
//   2. 退出码只从**最后一行**读。位置固定的声明先定位置再匹配，
//      否则全局搜会抓到别处的同形文本（比如错误消息里提到的"退出码 2"）。
//   3. 自引用闸：README 不许把 check:readme 自己当示例 —— 那等于用自己证明自己。

import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const README = join(ROOT, 'README.md');

const SELF_REFERENCE = ['check:readme', 'check-readme-commands'];
const MIN_BLOCKS = 5;

const text = readFileSync(README, 'utf8');
const problems = [];

for (const needle of SELF_REFERENCE) {
  if (text.includes(needle)) problems.push(`README 里出现了自引用命令「${needle}」—— 不能拿检查器自己当示例`);
}

const blocks = [...text.matchAll(/```console\r?\n([\s\S]*?)```/g)].map((m) => m[1].replace(/\r\n/g, '\n'));

if (blocks.length < MIN_BLOCKS) {
  problems.push(`README 里只有 ${blocks.length} 个 console 块，至少要有 ${MIN_BLOCKS} 个`);
}

const results = [];

blocks.forEach((block, i) => {
  const lines = block.split('\n');
  const head = lines[0] ?? '';
  if (!head.startsWith('$ ')) {
    problems.push(`第 ${i + 1} 个 console 块的第一行不是「$ 命令」，而是「${head}」`);
    return;
  }
  const cmd = head.slice(2).trim();
  const expected = lines.slice(1).join('\n').replace(/\s+$/, '');

  const parts = cmd.split(/\s+/).filter(Boolean);
  if (parts[0] === 'node') parts[0] = process.execPath;

  const run = spawnSync(parts[0], parts.slice(1), { cwd: ROOT, encoding: 'utf8', env: process.env });
  const actual = `${run.stdout ?? ''}`.replace(/\r\n/g, '\n').replace(/\s+$/, '');
  const stderr = `${run.stderr ?? ''}`.trim();

  if (run.error) {
    problems.push(`第 ${i + 1} 个块（${cmd}）无法执行：${run.error.message}`);
    return;
  }

  if (actual !== expected) {
    const exp = expected.split('\n');
    const act = actual.split('\n');
    let at = 0;
    while (at < exp.length && at < act.length && exp[at] === act[at]) at += 1;
    problems.push(
      `第 ${i + 1} 个块（${cmd}）输出不符，第 ${at + 1} 行起不同：\n` +
        `      期望：${exp[at] === undefined ? '（没有这一行）' : exp[at]}\n` +
        `      实际：${act[at] === undefined ? '（没有这一行）' : act[at]}`,
    );
    return;
  }

  // 退出码只认最后一行 —— 而且必须与进程真实退出码一致。
  const last = actual.split('\n').pop() ?? '';
  const m = /^退出码 (\d+)$/.exec(last);
  if (!m) {
    problems.push(`第 ${i + 1} 个块（${cmd}）最后一行不是「退出码 N」，而是「${last}」`);
    return;
  }
  const declared = Number(m[1]);
  if (declared !== run.status) {
    problems.push(`第 ${i + 1} 个块（${cmd}）最后一行写退出码 ${declared}，进程实际退出 ${run.status}`);
    return;
  }
  if (stderr !== '') {
    problems.push(`第 ${i + 1} 个块（${cmd}）往 stderr 写了东西：${stderr.split('\n')[0]}`);
    return;
  }

  results.push({ cmd, code: declared });
});

const out = [];
out.push(`README 命令校验 · ${blocks.length} 个 console 块`);
out.push('');

if (problems.length === 0) {
  for (const r of results) out.push(`  ok  退出码 ${r.code}  $ ${r.cmd}`);
  out.push('');
  out.push(`${results.length}/${blocks.length} 个块逐字节一致`);
  out.push('退出码 0');
  process.stdout.write(`${out.join('\n')}\n`);
  process.exitCode = 0;
} else {
  out.push(`问题（${problems.length} 条）`);
  for (const p of problems) out.push(`  - ${p}`);
  out.push('');
  out.push('退出码 1');
  process.stdout.write(`${out.join('\n')}\n`);
  process.exitCode = 1;
}
