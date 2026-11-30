// 服务进程内的定时同步：服务启动后就地排队，每天 SYNC_AT（默认 03:20）拉起一轮 daily-sync。
//
//   node tools/auto-sync.mjs        单独跑一个调度进程（前台）
//   SYNC_AT=04:10 node tools/auto-sync.mjs
//
// 被 tools/serve.mjs 和 dev server 直接引用时调 startAutoSync()；
// 设 NOSYNC=1 可以关掉（比如只想看界面、不想被测速任务占带宽）。
//
// 同步在独立子进程里跑（一次 50 分钟），不阻塞服务；服务重启不影响正在跑的一轮。
// 不引 cron 库：按墙钟算下一次触发点，服务器时区变了也不会漂。
import { spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const DIR = path.join(ROOT, '.tmp-research')
const LOG = path.join(DIR, 'sync-log.jsonl')
const OUT = path.join(DIR, 'sync-cron.log')
const LOCK = path.join(DIR, 'sync.lock')
const [AT_H, AT_M] = (process.env.SYNC_AT || '03:20').split(':').map(Number)
// 开机/重启时如果上一轮成功同步已经超过这么久，就别等 03:20 了，30 秒后补一轮
const CATCHUP_H = Number(process.env.SYNC_CATCHUP_H ?? 26)
const STALE_LOCK_MS = 3 * 3600e3

let started = false
let child = null
let timer = null

const nextAt = () => {
  const d = new Date()
  d.setHours(AT_H, AT_M, 0, 0)
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1)
  return d
}

const lastOk = () => {
  try {
    const lines = fs.readFileSync(LOG, 'utf8').trim().split('\n')
    for (let i = lines.length - 1; i >= 0; i--) {
      const r = JSON.parse(lines[i])
      if (r.ok) return Date.parse(r.at) || 0
    }
  } catch { /* 还没跑过任何一轮 */ }
  return 0
}

// 防止两个服务实例（或残留的 Windows 计划任务）同时开一轮
const locked = () => {
  try {
    return Date.now() - fs.statSync(LOCK).mtimeMs < STALE_LOCK_MS
  } catch {
    return false
  }
}

const tick = () => {
  clearTimeout(timer)
  const at = nextAt()
  console.log(`[sync] 下一轮 ${at.toLocaleString()}`)
  timer = setTimeout(run, at.getTime() - Date.now())
  if (timer.unref) timer.unref()
}

function run() {
  clearTimeout(timer)
  if (child) {
    console.log('[sync] 上一轮还在跑，跳过这次')
    tick()
    return
  }
  if (locked()) {
    console.log('[sync] 检测到别的实例正在同步（sync.lock），跳过这次')
    tick()
    return
  }
  fs.mkdirSync(DIR, { recursive: true })
  const stamp = new Date().toISOString()
  // 日志被别的进程占着（启动命令自己用 >> 追加到同一个文件就会这样）时不能让整轮作废：
  // 03:20 那次就是 openSync 抛 EBUSY 把调度进程直接崩掉了，一晚的同步全没跑
  let fd = -1
  try {
    fd = fs.openSync(OUT, 'a')
    fs.writeSync(fd, `\n===== ${stamp} 由服务进程定时触发\n`)
  } catch (e) {
    console.log(`[sync] 日志 ${path.basename(OUT)} 打不开（${e.code}），本轮子进程输出丢弃，照常跑`)
  }
  fs.writeFileSync(LOCK, stamp)
  const p = spawn(process.execPath, ['tools/daily-sync.mjs'], {
    cwd: ROOT,
    detached: true, // 服务重启/关终端时不连坐，一轮 50 分钟能跑完
    windowsHide: true,
    stdio: fd >= 0 ? ['ignore', fd, fd] : 'ignore'
  })
  child = p
  // spawn 失败时 error 和 close 都会来，收尾必须幂等，否则第二次 closeSync 会把宿主服务炸掉
  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    child = null
    try { fs.closeSync(fd) } catch { /* 已经关过 */ }
    fs.rmSync(LOCK, { force: true })
    tick()
  }
  p.on('error', e => {
    console.error('[sync] 起不来:', e.message)
    finish()
  })
  p.on('close', code => {
    console.log(`[sync] 本轮结束，退出码 ${code}，日志 ${path.relative(ROOT, OUT)}`)
    finish()
  })
  p.unref()
  console.log(`[sync] 开始同步，输出追加到 ${path.relative(ROOT, OUT)}`)
}

export function startAutoSync() {
  if (started) return
  if (process.env.NOSYNC === '1') {
    console.log('[sync] NOSYNC=1，定时同步已关闭')
    return
  }
  started = true
  const gap = Date.now() - lastOk()
  if (CATCHUP_H > 0 && gap > CATCHUP_H * 3600e3) {
    const h = gap ? Math.round(gap / 3600e3) : '∞'
    console.log(`[sync] 上次成功同步距今 ${h} 小时，30 秒后补一轮`)
    timer = setTimeout(run, 30e3)
    if (timer.unref) timer.unref()
  } else {
    tick()
  }
}

// 直接 node 跑时保持进程存活；被 serve.mjs / dev server 引用时不走到这里
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startAutoSync()
  if (!started) process.exit(0)
  process.stdin.resume()
  const keep = setInterval(() => {}, 1 << 30)
  process.on('SIGINT', () => {
    clearInterval(keep)
    process.exit(0)
  })
}