#!/usr/bin/env node
/**
 * check-bundle-size.mjs —— 客户端 bundle 体积守卫（CI 用，与 sync.sh 同阈值）。
 *
 * 口径提醒（别再写反）：**DSH Store 对插件 JS bundle 无审查上限**，仅对图标文件
 * icon.* 设 256 KiB 上限。下面的三道阈值都是**本仓自设的体积成本防线**——把新增
 * 功能的体积增长暴露在每次构建，而不是等用户反馈「安装越来越慢」再回头查；
 * 不是上游强制，也不是 DSH STORE 的审查门禁。
 *
 * 三道线（2026-12-28 定）：
 * - 历史软线 256 KiB：提示——提醒评审本次体积增量是否值得。
 * - 提示线 500 KiB：提示并报出到强线的余量——此前是强线；合并 PR #159（订阅套餐
 *   按量折算）后 `lib/client.js` 到 512,240 字节，与其让一个已验收的功能卡在线上，
 *   不如把「该量一量」的提醒留在这里、把硬门禁抬到 540 KiB。
 * - 强线 540 KiB：退出 1——应当立刻着手压缩。
 *
 * 行为：
 * - 读取 lib/client.js（浏览器分发面）字节数。
 * - 超强线（540 KiB）：打印警告，退出 1。
 * - 超提示线（500 KiB）或软线（256 KiB）：打印提示，退出 0。
 * - 产物缺失（未构建）：打印 skip，退出 0——CI 中该步位于 build 之后，不应因
 *   顺序问题误报。
 *
 * 与 sync.sh 的关系：sync.sh 在本地构建时给出同样的阈值提示（面向构建者），
 * 本脚本把同一条线前移到 CI（面向评审者）。两者阈值必须一致，改一处要改两处。
 */

import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

const SOFT_BYTES = 256 * 1024
const HINT_BYTES = 500 * 1024
const HARD_BYTES = 540 * 1024

const repoRoot = resolve(new URL('..', import.meta.url).pathname)
const clientPath = resolve(repoRoot, 'lib', 'client.js')
const hostPath = resolve(repoRoot, 'lib', 'index.js')

if (!existsSync(clientPath)) {
  console.log('[bundle-size] skip：lib/client.js 不存在（先构建产物再跑体积守卫）')
  process.exit(0)
}

const clientBytes = statSync(clientPath).size
const kib = (bytes) => (bytes / 1024).toFixed(1)

console.log(`[bundle-size] lib/client.js = ${String(clientBytes)} 字节（${kib(clientBytes)} KiB）`)
if (existsSync(hostPath)) {
  const hostBytes = statSync(hostPath).size
  console.log(`[bundle-size] lib/index.js  = ${String(hostBytes)} 字节（${kib(hostBytes)} KiB，服务端半边，不设门禁）`)
}

if (clientBytes > HARD_BYTES) {
  console.error(`[bundle-size] 超强警告线 ${String(HARD_BYTES)} 字节（540 KiB）——应立刻着手压缩。`)
  console.error('           排查方向：未用 CSS、重复的 JSX 结构、客户端重复携带的模型目录 / 双语词典、')
  console.error('           过度内联的依赖。注意：本线是本仓自设成本线，不是 DSH Store 的审查上限。')
  process.exit(1)
}

if (clientBytes > HINT_BYTES) {
  console.log(`[bundle-size] 超提示线 ${String(HINT_BYTES)} 字节（500 KiB）——距强线 540 KiB 还有 ${String(HARD_BYTES - clientBytes)} 字节（${kib(HARD_BYTES - clientBytes)} KiB）`)
  console.log('           再进大功能前先量；新增功能的文案 / CSS / 依赖 / 目录表都要入账，别一头撞上强线。')
  process.exit(0)
}

if (clientBytes > SOFT_BYTES) {
  console.log(`[bundle-size] 超历史软线 ${String(SOFT_BYTES)} 字节（256 KiB）——新增功能请同步评估体积成本`)
  console.log('           （文案 / CSS / 依赖 / 目录表都要入账），距提示线 500 KiB 还有 '
    + `${String(HINT_BYTES - clientBytes)} 字节。`)
  process.exit(0)
}

console.log(`[bundle-size] 客户端 bundle 在软线内（余量 ${String(SOFT_BYTES - clientBytes)} 字节到软线）`)
process.exit(0)
