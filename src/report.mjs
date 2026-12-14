// 渲染层。只做排版，不做判定 —— 所有结论都由 analyze / verdict 算好传进来。
//
// 两条排版规矩（都是踩过的坑）：
//   1. 列宽从内容算，不手写。手写数组少给一列，最后两列会粘成一个看起来像新值的词。
//   2. 长说明不塞进表格。表格只放短字段（编号、严重度、次数），
//      说明另起一块 —— 否则一行 200 列，终端折行后表格结构全毁。

import { displayWidth, padTo, truncateTo } from './text.mjs';
import { RULES } from './rules.mjs';
import { VERDICT_LABEL, exitCodeOf, verdictOf } from './verdict.mjs';
import { cacheability } from './vary.mjs';

// sync 会断言它等于 package.json 的 version —— 版本号不能靠记忆。
export const VERSION = '0.1.0';

const FORMAT_LABEL = { har: 'HAR', simple: '简单格式' };

const SOUNDNESS_TEXT = {
  refuted: '被证伪',
  proven: '未观测到反例',
  unknown: '不可判',
  none: '不适用',
};

const GAP = 2;

function table(rows) {
  if (rows.length === 0) return '';
  const cols = rows[0].length;
  const widths = Array.from({ length: cols }, (_, i) =>
    Math.max(...rows.map((r) => displayWidth(String(r[i] ?? '')))),
  );
  return rows
    .map((cells) => {
      const line = cells
        .map((c, i) => (i === cols - 1 ? String(c ?? '') : padTo(String(c ?? ''), widths[i] + GAP)))
        .join('');
      return `  ${line}`.replace(/\s+$/, '');
    })
    .join('\n');
}

function block(head, body) {
  const lines = [`  ${head}`];
  for (const line of body) lines.push(`    ${line}`);
  return lines.join('\n');
}

function groupWitness(g) {
  if (g.size === 1) return '只有一次';
  if (g.varyInconsistent) return 'Vary 声明不一致';
  if (g.collision) {
    // 只有 Cookie 不同的碰撞，解释权在 KP031（个性化 + 共享缓存），这里标出来免得读者
    // 翻遍输出找不到对应的 KP001。
    const dims = g.collision.dims;
    if (dims.length === 1 && dims[0] === 'cookie') return '碰撞（Cookie）';
    return '碰撞';
  }
  if (g.covered) return `覆盖：${g.covered.fields.join(', ')}`;
  if (g.allSame) return '响应全部相同';
  return '未判定';
}

export function renderAnalysis(result) {
  const { stats, findings } = result;
  const verdict = verdictOf(findings);
  const lines = [];

  lines.push(
    `keyproof ${VERSION} · ${FORMAT_LABEL[result.format] ?? result.format} · ` +
      `${stats.entryCount} 条记录（${stats.respondedCount} 条有响应）`,
  );
  lines.push('');

  lines.push('结论');
  lines.push(
    table([
      ['维度', '判定', '依据'],
      ['缓存键', stats.keySoundness, stats.keySoundnessReason],
      ['分区键', stats.partitionSoundness, stats.partitionSoundnessReason],
      ['整体', verdict, VERDICT_LABEL[verdict] ?? verdict],
    ]),
  );
  lines.push('');
  lines.push(
    `  ${SOUNDNESS_TEXT[stats.keySoundness]} / ${SOUNDNESS_TEXT[stats.partitionSoundness]}` +
      ` · 主键 ${stats.groupCount} 组（${stats.multiGroupCount} 组出现多次，共 ${stats.pairCount} 对可比）`,
  );

  if (findings.length === 0) {
    lines.push('');
    lines.push('问题');
    lines.push('  没有发现问题。');
  } else {
    lines.push('');
    lines.push(`问题（${findings.length} 条）`);
    for (const f of findings) {
      const where = f.entry === undefined || f.entry === null ? '整体' : `第 ${f.entry + 1} 条`;
      lines.push('');
      lines.push(`  ${f.code} · ${severityText(f.severity)} · ${where}`);
      lines.push(`    ${f.detail}`);
      if (f.raw) lines.push(`    原始：${truncateTo(f.raw, 120)}`);
    }
  }

  lines.push('');
  lines.push(`主键分组（${stats.groupCount} 组）`);
  if (result.groups.length === 0) {
    lines.push('  没有可分组的有响应记录。');
  } else {
    const rows = [['#', '主键', '次数', '见证']];
    result.groups.forEach((g, i) => {
      rows.push([String(i + 1), truncateTo(g.key, 58), String(g.size), groupWitness(g)]);
    });
    lines.push(table(rows));
  }

  if (result.skipped.length > 0) {
    lines.push('');
    lines.push(`跳过的配对（${result.skipped.length} 个桶）`);
    for (const s of result.skipped) {
      lines.push(`  ${s.bucket} · ${s.pairs} 对 · ${s.reason} —— 这些对没有参与 KP006 判定`);
    }
  }

  lines.push('');
  lines.push(`退出码 ${exitCodeOf(verdict)}`);
  return lines.join('\n');
}

function severityText(severity) {
  if (severity === 'error') return '错误';
  if (severity === 'warning') return '警告';
  return '提示';
}

export function renderRules() {
  const sorted = [...RULES].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  const lines = [`规则表（${sorted.length} 条）`];
  for (const r of sorted) {
    lines.push('');
    lines.push(`  ${r.code} · ${severityText(r.severity)} · ${r.title}`);
    lines.push(`    条件：${r.when}`);
    lines.push(
      `    见证：${r.witness.kind === 'fixture' ? r.witness.file : `变异 ${r.witness.id}（无法用录制触发的判据）`}`,
    );
  }
  lines.push('');
  lines.push(`退出码 ${exitCodeOf('clean')}`);
  return lines.join('\n');
}

export function renderKeys(result) {
  const lines = [`缓存键（宽松规范化层）· ${result.entries.length} 条`];
  lines.push('');
  const rows = [['#', '方法', '主键', '次键（Vary）']];
  for (const e of result.entries) {
    if (!e.hasResponse) {
      rows.push([String(e.index + 1), e.method, '（无响应，不参与）', '—']);
      continue;
    }
    const secondary = e.vary.star
      ? '*（不可复用）'
      : e.vary.fields.length === 0
        ? '（无）'
        : e.vary.fields.map((f) => `${f}=${truncateTo(e.reqHeaders[f] ?? '（缺失）', 18)}`).join(' & ');
    rows.push([String(e.index + 1), e.method, truncateTo(`https://${e.host}${e.path}`, 52), secondary]);
  }
  lines.push(table(rows));
  lines.push('');
  lines.push(`退出码 ${exitCodeOf('clean')}`);
  return lines.join('\n');
}

export function renderVary(result) {
  const lines = [`Vary 与可缓存性 · ${result.entries.length} 条`];
  lines.push('');
  const rows = [['#', 'Vary', '可共享缓存', '依据', 'Age']];
  for (const e of result.entries) {
    if (!e.hasResponse) {
      rows.push([String(e.index + 1), '（无响应）', 'unknown', '没有响应', '—']);
      continue;
    }
    const vary = e.vary.star ? '*' : e.vary.fields.length === 0 ? '（无）' : e.vary.fields.join(', ');
    const cab = cacheabilityOf(e);
    rows.push([
      String(e.index + 1),
      truncateTo(vary, 24),
      cab.kind,
      truncateTo(cab.reason, 46),
      e.resHeaders.age ?? '—',
    ]);
  }
  lines.push(table(rows));
  lines.push('');
  lines.push(`退出码 ${exitCodeOf('clean')}`);
  return lines.join('\n');
}

// 报告层不重新实现可缓存性判定，只调用一次并缓存结果。
function cacheabilityOf(entry) {
  return cacheability(entry.cc, entry.vary, entry.status);
}
