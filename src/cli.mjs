// CLI。只负责"参数 → 命令 → 渲染"，不在这里做任何判定。
//
// 退出码分工（屏幕最后一行必须能找到对应数字）：
//   0 干净 / 只有提示 / 描述型命令（rules、keys、vary）
//   1 有 error 或 warning
//   2 用法错误、文件读不了、JSON 不合法
//   3 证据不足（弃权）：没有可比较的对象，或两套键实现不一致
//
// 描述型命令不继承推断型退出码：`keys` 打印出来的东西永远是事实，
// 它不该因为录制里有碰撞就退 1 —— 那是 analyze 的结论。

import { readFileSync } from 'node:fs';
import { InputError, normalizeRecording } from './input.mjs';
import { analyze } from './analyze.mjs';
import { exitCodeOf, verdictOf } from './verdict.mjs';
import { renderAnalysis, renderKeys, renderRules, renderVary } from './report.mjs';

const COMMANDS = new Set(['analyze', 'keys', 'vary', 'rules']);
const LEVELS = new Set(['raw', 'loose', 'decoded']);

const USAGE = [
  'keyproof — 判 HTTP 键健全性：Vary 有没有覆盖真正改变了响应的维度，分区 cookie 是不是真的在分区',
  '',
  '用法',
  '  keyproof <录制文件>            等价于 analyze',
  '  keyproof analyze <录制文件>    判缓存键与分区键，给出三值结论',
  '  keyproof keys <录制文件>       打印每条记录算出的键（描述型，恒退 0）',
  '  keyproof vary <录制文件>       打印 Vary 与可缓存性（描述型，恒退 0）',
  '  keyproof rules                 打印规则表（不读录制）',
  '',
  '选项',
  '  --level=raw|loose|decoded      主键规范化层级，默认 loose',
  '',
  '退出码：0 干净 · 1 有问题 · 2 用法错误 · 3 证据不足',
].join('\n');

function usageError(message) {
  return { code: 2, output: `${message}\n\n${USAGE}\n退出码 2` };
}

export function run(argv) {
  const args = [...argv];
  let command = 'analyze';
  if (args.length > 0 && COMMANDS.has(args[0])) command = args.shift();

  let level = 'loose';
  const files = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--help' || a === '-h') return { code: 0, output: USAGE };
    if (a === '--level') {
      const v = args[i + 1];
      if (v === undefined) return usageError('--level 需要一个值');
      level = v;
      i += 1;
      continue;
    }
    if (a.startsWith('--level=')) {
      level = a.slice('--level='.length);
      continue;
    }
    if (a.startsWith('-')) return usageError(`不认识的选项：${a}`);
    files.push(a);
  }

  if (!LEVELS.has(level)) return usageError(`--level 只接受 raw / loose / decoded，收到「${level}」`);

  // 描述型命令：不读录制，也就没有"证据不足"这回事。
  if (command === 'rules') {
    if (files.length !== 0) return usageError('rules 不接受录制文件');
    return { code: 0, output: renderRules() };
  }

  if (files.length !== 1) return usageError(`${command} 需要且只需要一个录制文件`);

  let raw;
  try {
    raw = JSON.parse(readFileSync(files[0], 'utf8'));
  } catch (err) {
    if (err && err.code === 'ENOENT') return usageError(`找不到文件：${files[0]}`);
    return usageError(`不是合法 JSON：${err && err.message ? err.message : String(err)}`);
  }

  let recording;
  try {
    recording = normalizeRecording(raw);
  } catch (err) {
    if (err instanceof InputError) {
      const code = err.kind === 'empty' ? 3 : 2;
      return { code, output: `输入无法使用：${err.message}\n退出码 ${code}` };
    }
    throw err;
  }

  const result = analyze(recording, { level });

  if (command === 'keys') return { code: 0, output: renderKeys(result) };
  if (command === 'vary') return { code: 0, output: renderVary(result) };

  const verdict = verdictOf(result.findings);
  return { code: exitCodeOf(verdict), output: renderAnalysis(result) };
}
