// 结论与退出码。纯叶子：只依赖 rules.mjs 的严重度约定。
//
// 五档 verdict，不是三档 —— 因为「有提示」和「干净」在屏幕上必须分开，
// 而「弃权」不能被折叠进任何一边（铁律 5：算不出来 ≠ 不成立）。
//
//   error     ≥1 条 error                 → 1
//   warning   ≥1 条 warning               → 1
//   abstained ≥1 条弃权码，且没有 error/warning → 3
//   notes     只有普通 info               → 0
//   clean     没有任何 finding            → 0
//
// 弃权码排在 notes 之前：一条 KP041 说的是"键健全性这一维根本没判"，
// 它不能被同一次运行里的 KP008 之类普通提示冲淡成"没问题"。

export const ABSTAIN_CODES = new Set(['KP040', 'KP041', 'KP042', 'KP043']);

export const EXIT_CODES = {
  clean: 0,
  notes: 0,
  warning: 1,
  error: 1,
  abstained: 3,
  usage: 2,
};

export const VERDICT_LABEL = {
  clean: '干净',
  notes: '只有提示',
  warning: '有警告',
  error: '有错误',
  abstained: '证据不足（弃权）',
  usage: '用法错误',
};

export function verdictOf(findings) {
  if (findings.some((f) => f.severity === 'error')) return 'error';
  if (findings.some((f) => f.severity === 'warning')) return 'warning';
  if (findings.length === 0) return 'clean';
  if (findings.some((f) => ABSTAIN_CODES.has(f.code))) return 'abstained';
  return 'notes';
}

export function exitCodeOf(verdict) {
  const code = EXIT_CODES[verdict];
  return code === undefined ? EXIT_CODES.usage : code;
}
