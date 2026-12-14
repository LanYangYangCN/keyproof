import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/keyproof.mjs', import.meta.url));
const EXAMPLES = fileURLToPath(new URL('../examples/', import.meta.url));

function runCli(args) {
  const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });
  const lines = String(r.stdout ?? '').trimEnd().split('\n');
  return { code: r.status, out: String(r.stdout ?? ''), err: String(r.stderr ?? ''), last: lines[lines.length - 1] };
}

// 退出码必须能在屏幕上找到那一行 —— 所以每个断言都读最后一行，不只看 status。
function assertExit(result, expected) {
  assert.equal(result.code, expected, `退出码应为 ${expected}，实际 ${result.code}\n${result.out}${result.err}`);
  assert.equal(result.last, `退出码 ${expected}`, `最后一行应当是「退出码 ${expected}」，实际是「${result.last}」`);
}

const tmp = mkdtempSync(join(tmpdir(), 'keyproof-cli-'));

test('rules：不读录制，恒退 0，24 条规则全部列出', () => {
  const r = runCli(['rules']);
  assertExit(r, 0);
  assert.match(r.out, /规则表（24 条）/);
  assert.match(r.out, /KP001 · 错误 · 键碰撞/);
  assert.match(r.out, /KP043 · 提示 · 两套键实现结论不一致/);
});

test('rules 拒绝多余参数（它是描述型命令，不该读文件）', () => {
  const r = runCli(['rules', 'examples/stable.json']);
  assertExit(r, 2);
  assert.match(r.out, /rules 不接受录制文件/);
});

test('analyze 干净录制：退出码 0', () => {
  const r = runCli([join(EXAMPLES, 'stable.json')]);
  assertExit(r, 0);
  assert.match(r.out, /KP008 · 提示 · 第 1 条/);
});

test('analyze 有错误：退出码 1，且屏幕上能读到 KP001 那一条', () => {
  const r = runCli([join(EXAMPLES, 'vary-missing.json')]);
  assertExit(r, 1);
  assert.match(r.out, /KP001 · 错误 · 第 1 条/);
  assert.match(r.out, /缓存键  refuted/);
});

test('analyze 证据不足：退出码 3，而不是 0', () => {
  const r = runCli([join(EXAMPLES, 'single-request.json')]);
  assertExit(r, 3);
  assert.match(r.out, /KP041 · 提示 · 整体/);
  assert.match(r.out, /整体    abstained/);
});

test('keys 是描述型命令：录制里有碰撞也退 0，并打印次键', () => {
  // vary-missing 的响应没有 Vary —— 次键是「（无）」，但主键已经撞了。
  const collision = runCli(['keys', join(EXAMPLES, 'vary-missing.json')]);
  assertExit(collision, 0);
  assert.match(collision.out, /缓存键（宽松规范化层）· 2 条/);
  assert.match(collision.out, /（无）/);

  const varied = runCli(['keys', join(EXAMPLES, 'slash-differs.json')]);
  assertExit(varied, 0);
  assert.match(varied.out, /accept-language=en/);
  assert.match(varied.out, /accept-language=zh/);
});

test('vary 打印可共享缓存判定与依据', () => {
  const r = runCli(['vary', join(EXAMPLES, 'shared-partitioned.json')]);
  assertExit(r, 0);
  assert.match(r.out, /Vary 与可缓存性 · 2 条/);
  assert.match(r.out, /shared/);
  assert.match(r.out, /s-maxage=300/);
});

test('--level=raw 改变分组：同一主机的大小写不再合并', () => {
  const file = join(tmp, 'case.json');
  writeFileSync(
    file,
    JSON.stringify({
      entries: [
        { method: 'GET', url: 'https://A.test/x', response: { status: 200, headers: {} }, body: 'A' },
        { method: 'GET', url: 'https://a.test/x', response: { status: 200, headers: {} }, body: 'B' },
      ],
    }),
  );
  const loose = runCli([file]);
  assert.match(loose.out, /主键 1 组/);
  const raw = runCli([`--level=raw`, file]);
  assert.match(raw.out, /主键 2 组/);
});

test('没有参数：退出码 2，且打印用法', () => {
  const r = runCli([]);
  assertExit(r, 2);
  assert.match(r.out, /keyproof — 判 HTTP 键健全性/);
});

test('文件不存在：退出码 2，说明是找不到文件', () => {
  const r = runCli([join(tmp, 'nope.json')]);
  assertExit(r, 2);
  assert.match(r.out, /找不到文件/);
});

test('不是合法 JSON：退出码 2', () => {
  const file = join(tmp, 'broken.json');
  writeFileSync(file, '{ entries: [ }');
  const r = runCli([file]);
  assertExit(r, 2);
  assert.match(r.out, /不是合法 JSON/);
});

test('空 entries：退出码 3 —— 空输入是真空通过，不是干净', () => {
  const file = join(tmp, 'empty.json');
  writeFileSync(file, JSON.stringify({ entries: [] }));
  const r = runCli([file]);
  assertExit(r, 3);
  assert.match(r.out, /entries 为空/);
});

test('不认识的选项与非法 level：退出码 2', () => {
  const bogus = runCli(['--level=strict', join(EXAMPLES, 'stable.json')]);
  assertExit(bogus, 2);
  assert.match(bogus.out, /--level 只接受 raw \/ loose \/ decoded/);

  const unknown = runCli(['--json', join(EXAMPLES, 'stable.json')]);
  assertExit(unknown, 2);
  assert.match(unknown.out, /不认识的选项：--json/);
});

test('HAR 格式也能读：log.entries 里的 request/response 结构', () => {
  const file = join(tmp, 'har.json');
  writeFileSync(
    file,
    JSON.stringify({
      log: {
        entries: [
          {
            request: { method: 'GET', url: 'https://h.test/x', headers: [{ name: 'accept-language', value: 'en' }] },
            response: { status: 200, headers: [{ name: 'vary', value: 'accept-language' }], content: { text: 'A' } },
          },
          {
            request: { method: 'GET', url: 'https://h.test/x', headers: [{ name: 'accept-language', value: 'zh' }] },
            response: { status: 200, headers: [{ name: 'vary', value: 'accept-language' }], content: { text: 'B' } },
          },
        ],
      },
    }),
  );
  const r = runCli([file]);
  assertExit(r, 0);
  assert.match(r.out, /HAR · 2 条记录/);
  assert.match(r.out, /缓存键  proven/);
});
