// 公共 API。src 里每个 export 都必须在这里出现一次（scripts/check-rules-sync.mjs 逐个核），
// 反过来这里也不许出现 src 里没有的名字 —— 孤儿导出和漏收录都是对账失败。
//
// 分层（ARCHITECTURE.md 有依赖图）：
//   叶子层   text · url · vary · cookie        —— 不 import 任何内部模块
//   站点层   site                              —— 只依赖 url 的 canonicalHost
//   输入层   input                             —— 归一化，只提取事实
//   判据层   keys · observe · chips · altkey   —— 两把键的定义与观测
//   编排层   crosscheck · analyze · verdict    —— 互证、主流程、三值结论
//   呈现层   report · cli                      —— 排版与参数

export { displayWidth, padTo, truncateTo } from './text.mjs';

export {
  removeDotSegments,
  normalizePercent,
  hasBadPercent,
  decodePercent,
  splitUrl,
  canonicalHost,
  keyOf,
  queryPairs,
  querySameSetDifferentOrder,
  classify,
} from './url.mjs';

export { parseVary, parseCacheControl, cacheability, contradictions } from './vary.mjs';

export { isIpHost, siteOf, topLevelSiteOf } from './site.mjs';

export { InputError, bodyHash, responseSignature, normalizeRecording } from './input.mjs';

export { parseSetCookie } from './cookie.mjs';

export {
  primaryKey,
  headerValue,
  secondaryKey,
  cacheKeyOf,
  varyCovers,
  diffDimensions,
  redundantVaryFields,
  partitionKeyOf,
} from './keys.mjs';

export { RULES, RULE_BY_CODE, SEVERITY_ORDER, SEVERITY_LABEL, sortFindings } from './rules.mjs';

export { groupByPrimary, analyzeGroup } from './observe.mjs';

export { isFirstParty, analyzeCookies } from './chips.mjs';

export { altLooseKey, altPrimaryKey, altSecondaryKey, altCacheKey } from './altkey.mjs';

export { crosscheckPrimary } from './crosscheck.mjs';

export { analyze } from './analyze.mjs';

export { ABSTAIN_CODES, EXIT_CODES, VERDICT_LABEL, verdictOf, exitCodeOf } from './verdict.mjs';

export { VERSION, renderAnalysis, renderRules, renderKeys, renderVary } from './report.mjs';

export { run } from './cli.mjs';
