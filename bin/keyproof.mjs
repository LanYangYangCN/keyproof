#!/usr/bin/env node
// 薄壳：只做两件事 —— 把 argv 交给 run()，把结果写出去。
// 用 process.exitCode 而不是 process.exit()：后者会在 stdout 还有未冲刷的数据时截断输出。

import { run } from '../src/cli.mjs';

const { code, output } = run(process.argv.slice(2));
process.stdout.write(`${output}\n`);
process.exitCode = code;
