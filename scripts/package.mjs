#!/usr/bin/env node
/**
 * 一键打包：产出自包含的部署目录 ./output
 *
 * 目录结构（./output 即应用根目录）：
 *   output/
 *   ├── dist/          <- 后端编译产物，启动入口 dist/server.js
 *   ├── node_modules/  <- 仅生产依赖
 *   ├── package.json
 *   ├── public/        <- 前端静态资源（纯 API 部署时不存在）
 *   ├── audio/         <- 运行时音频目录，建议挂持久卷
 *   └── logs/
 *
 * 用法：pnpm package
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(root, 'output')
// pnpm deploy 落地前会 rmdir 目标目录。Windows 下 output 可能被 IDE、资源管理器或
// 残留进程占用，导致 EBUSY。先 deploy 到 staging 再复制进 output，避开对 output 的删除。
const STAGE = path.join(root, '.output-stage')
const isWin = process.platform === 'win32'

const c = {
  cyan: (s) => `\x1b[36m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
}

const step = (msg) => console.log(`\n${c.cyan('▸')} ${msg}`)
const warn = (msg) => console.log(`${c.yellow('  !')} ${msg}`)
const die = (msg) => {
  console.error(`\n${c.red('✗')} ${msg}`)
  process.exit(1)
}

/** 以 root 为 cwd 执行 pnpm；tolerant 时非零退出不中断（产物另行校验）。 */
function run(args, label, { tolerant = false } = {}) {
  step(label)
  const r = spawnSync('pnpm', args, { cwd: root, stdio: 'inherit', shell: isWin })
  if (r.error) die(`${label} 无法启动：${r.error.message}`)
  if (r.status !== 0) {
    if (tolerant) {
      warn(`${label} 返回 ${r.status}，继续校验产物完整性`)
      return
    }
    die(`${label} 失败（exit ${r.status}）`)
  }
}

/** 递归遍历文件（不跟随软链）。 */
function walk(dir, onFile) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, onFile)
    else if (e.isFile()) onFile(p)
  }
}

function dirSize(dir) {
  let total = 0
  walk(dir, (p) => {
    total += fs.statSync(p).size
  })
  return total
}

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`

// 1. 清理 ---------------------------------------------------------------
step('清理旧的 output')
fs.rmSync(STAGE, { recursive: true, force: true })
// 只清空内容，不删目录本身：目录被别的进程当作工作目录时 Windows 会拒绝删除。
if (fs.existsSync(OUT)) {
  for (const entry of fs.readdirSync(OUT)) {
    fs.rmSync(path.join(OUT, entry), { recursive: true, force: true })
  }
}

// 2. 构建 ---------------------------------------------------------------
run(['--filter', '@easy-voice/backend', 'build'], '编译后端（tsc）')
run(['--filter', '@easy-voice/frontend', 'build'], '构建前端（vite）')

// 3. 裁剪生产依赖 -------------------------------------------------------
// --legacy：pnpm 10 的 legacy deploy 模式，产物为实体文件而非 workspace 软链。
// node-linker=hoisted：关键。默认的 isolated 模式会在 node_modules 顶层建符号链接，
//   而 pnpm 在 Windows 上把这些链接写成绝对路径（F:\...），拷到 Linux 后全部失效，
//   运行时报 Cannot find module 'express'。hoisted 产出纯实体目录，跨平台可移植。
run(
  [
    '--filter',
    '@easy-voice/backend',
    'deploy',
    '--prod',
    '--legacy',
    '--config.node-linker=hoisted',
    '.output-stage',
  ],
  '裁剪生产依赖（pnpm deploy）',
  { tolerant: true } // .bin 下的 .cmd/.ps1 shim 偶发写失败，不影响 require
)

const stagedServer = path.join(STAGE, 'dist', 'server.js')
if (!fs.existsSync(stagedServer)) {
  die('打包结果异常：未找到后端产物 dist/server.js（deploy 未完成）')
}

// 依赖必须是实体目录：出现符号链接说明 hoisted 未生效，产物传到别的机器会崩。
const stagedExpress = path.join(STAGE, 'node_modules', 'express')
if (!fs.existsSync(stagedExpress)) {
  die('打包结果异常：node_modules/express 缺失，依赖未正确安装')
}
if (fs.lstatSync(stagedExpress).isSymbolicLink()) {
  die('打包结果异常：node_modules 仍是符号链接结构，跨机器部署会失败（hoisted 未生效）')
}

// 把 staging 内容搬进 output
step('写入 output')
fs.mkdirSync(OUT, { recursive: true })
for (const entry of fs.readdirSync(STAGE)) {
  fs.cpSync(path.join(STAGE, entry), path.join(OUT, entry), { recursive: true })
}
try {
  fs.rmSync(STAGE, { recursive: true, force: true })
} catch {
  warn('临时目录 .output-stage 未能删除，可手动清理')
}

// 4. 瘦身 ---------------------------------------------------------------
// 后端 build 已关闭 sourcemap，这里只兜底清理后端产物目录，
// 不触碰 node_modules（依赖包自带的 .map 属于包内容，删了反而破坏完整性）。
let dropped = 0
let blocked = 0
walk(path.join(OUT, 'dist'), (p) => {
  if (!p.endsWith('.js.map')) return
  try {
    fs.unlinkSync(p)
    dropped++
  } catch {
    blocked++
  }
})
if (dropped) step(`清理残留 sourcemap（${dropped} 个）`)
if (blocked) warn(`${blocked} 个 sourcemap 未能删除，不影响运行，可手动清理`)

// 5. 前端静态资源 -------------------------------------------------------
const publicSrc = path.join(root, 'packages', 'backend', 'public')
if (fs.existsSync(publicSrc)) {
  step('复制前端静态资源 → output/public')
  fs.cpSync(publicSrc, path.join(OUT, 'public'), { recursive: true })
} else {
  warn('未找到 packages/backend/public，跳过（纯 API 部署可忽略）')
}

// 6. 运行时目录 ---------------------------------------------------------
step('创建运行时目录 audio/ logs/')
for (const d of ['audio', 'audio/.cache', 'logs']) {
  fs.mkdirSync(path.join(OUT, d), { recursive: true })
}

// 7. 报告 ---------------------------------------------------------------
const total = dirSize(OUT)
const appSize = dirSize(path.join(OUT, 'dist'))
const depSize = dirSize(path.join(OUT, 'node_modules'))

console.log(`\n${c.green('✓ 打包完成')}`)
console.log(`  ${c.dim('产物目录')}  ${OUT}`)
console.log(`  ${c.dim('总体积')}    ${mb(total)}`)
console.log(`  ${c.dim('后端代码')}  ${mb(appSize)}`)
console.log(`  ${c.dim('生产依赖')}  ${mb(depSize)}`)

console.log(`
${c.cyan('部署到服务器')}
  ${c.dim('# 1. 传输（audio/logs 不要覆盖线上数据）')}
  rsync -av --exclude audio --exclude logs output/ user@host:/opt/easyvoice/

  ${c.dim('# 2. 启动（需 node>=20、ffmpeg，且 cwd 必须是应用根目录）')}
  cd /opt/easyvoice
  NODE_ENV=production PORT=3000 node dist/server.js

${c.cyan('本地验证打包产物')}
  pnpm start:output

${c.yellow('注意')} 服务器必须安装 ffmpeg，否则长文本 /generate 的音频拼接会失败。
       FFMPEG_PATH 可指定非标准安装路径。
`)
