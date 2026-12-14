// 互证：主实现与第二实现算出的**主键**逐条比对。
//
// 边界必须说清（否则就是自欺）：
//   互证覆盖的只有主键 —— 也就是 URL 规范化。两侧的机制真的不同：
//   主实现是正则切分 + 手写 RFC 3986 点段消解 + 手工去默认端口；
//   第二实现把这件事整个交给 WHATWG `new URL()` 的序列化器。
//   两条路径同时错的可能性很低，所以不一致本身是有信息量的。
//
//   次键（Vary 字段）**不在互证范围内**：两侧都从同一份"字段名小写去重保序"的
//   约定出发，算出同样的字符串是构造出来的，不是独立算出来的。
//   拿它当互证只会得到一个永远绿灯的检查器（铁律 14）。
//
// 不一致时不挑一个"看起来对"的继续跑，而是发 KP043 并让整体弃权：
// 键本身都不确定，后面的碰撞判定就没有意义。

import { primaryKey } from './keys.mjs';
import { altPrimaryKey } from './altkey.mjs';

export function crosscheckPrimary(entries) {
  const mismatches = [];
  for (const e of entries) {
    const main = primaryKey(e, 'loose');
    const alt = altPrimaryKey(e);
    // 第二实现解析不了（极端畸形 URL）：交给 KP007 说，不在这里重复报。
    if (alt === null) continue;
    if (main === alt) continue;
    mismatches.push({ entry: e.index, url: e.url.raw, main, alt });
  }
  return mismatches;
}
