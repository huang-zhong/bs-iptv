// 每日同步：iptv-org 全量 → 国内合集 → 实测补测 → 重建前端数据。
//
//   node tools/daily-sync.mjs                 正常一轮（补测上限 1500 条）
//   node tools/daily-sync.mjs --limit=200     先小跑一轮看看
//   node tools/daily-sync.mjs --skip-probe    只换源重建，不跑探针
//
// 凌晨同步要机器醒着，注册任务时带上唤醒参数，命令见 tools/schedule.md。
// 整轮只做一件事：任一步挂了就不重建数据，
// public/data 里留着的还是上一次的好结果，界面不会出现「源没了」的空星球。
import { spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const LOG = path.join(ROOT, '.tmp-research', 'sync-log.jsonl')
// 3000 条：在册还有 8500 多条偶发失败等着复测，1500 一轮排十几天才转完，GRACE_H 缓冲期都熬不过
const LIMIT = Number((process.argv.find(a => a.startsWith('--limit')) || '').split('=')[1] || 3000)
// 12 并发：同主机的任务已经在队列里错峰（spreadHosts），再往上就会被源站 RST、反判一批活源为死
const CONC = process.env.CONC || '12'
const SKIP_PROBE = process.argv.includes('--skip-probe')

const sleep = ms => new Promise(r => setTimeout(r, ms))

async function run(name, args, env = {}) {
  const t0 = Date.now()
  console.log(`\n===== ${name}  node ${args.join(' ')}`)
  const out = []
  const code = await new Promise(res => {
    const p = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env } })
    const grab = buf => { const s = String(buf).replace(/\r/g, ''); process.stdout.write(s); out.push(s) }
    p.stdout.on('data', grab)
    p.stderr.on('data', grab)
    p.on('error', () => res(-1))
    p.on('close', res)
  })
  const secs = Math.round((Date.now() - t0) / 1000)
  console.log(`----- ${name} 退出码 ${code}，用时 ${secs}s`)
  return { name, code, secs, tail: out.join('').split('\n').filter(x => x.trim()).slice(-3).join(' | ').slice(0, 300) }
}

// 探针写的是 .tmp-research/quality.json，边跑边落盘；先抄一份当前打包结果好对比
function shipped() {
  try {
    const st = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/stations.json'), 'utf8'))
    return {
      stations: st.length,
      proven: st.filter(s => s.proven).length,
      // proven 只保证解得出画面；首选线路实测跑得满码率的才是「点开就能顺播」的台
      smooth: st.filter(s => s.streams[0]?.rt === true).length,
      // 靠一次失败缓冲撑住 proven 的台数（本轮没复测通）
      flaky: st.filter(s => s.flaky).length
    }
  } catch {
    return { stations: 0, proven: 0, smooth: 0, flaky: 0 } // 首轮还没有数据，正常
  }
}

const before = shipped()
fs.mkdirSync(path.dirname(LOG), { recursive: true })
const steps = []
let halt = ''

steps.push(await run('iptv-org', ['tools/fetch-iptv-org.mjs']))
if (steps.at(-1).code !== 0) halt = 'iptv-org 没抓下来'

if (!halt) {
  steps.push(await run('国内合集', ['tools/fetch-sources.mjs']))
  if (steps.at(-1).code !== 0) halt = '国内合集没抓下来'
}

if (!halt && !SKIP_PROBE) {
  // 探针只认 stations.json 里已经在册的线路，新抓来的源得先打一版包才进得了待测池。
  // 代价是预打包会先把没测过的新台放出去（不带「实测能播」标记、只看可播会收起来），
  // 换来新源当天出结论而不是等明天。这一版包挂了就不测了，别拿半截数据去探
  steps.push(await run('预打包', ['tools/build-data.mjs']))
  if (steps.at(-1).code !== 0) halt = '预打包失败'
}

if (!halt && !SKIP_PROBE) {
  // 名额六成复测过期活源（最老的先测），四成开荒；12 小时内测过的活源不重复打扰。
  // 探针中途断掉不拦重建——缓存里已有的实测结果照样够用。
  // 预算卡在计划任务的 3 小时上限内：源站再慢也要留出重建和写日志的时间
  steps.push(await run('实测补测', ['tools/probe-quality.mjs', `--limit=${LIMIT}`, '--budget=8400'], { CONC }))
  if (steps.at(-1).code !== 0) console.log('探针没跑完，直接拿现有实测结果重建')
}

steps.push(await run('重建数据', ['tools/build-data.mjs']))
if (steps.at(-1).code !== 0) halt = '重建失败，界面继续用旧数据'

const after = shipped()
const rec = {
  at: new Date().toISOString(),
  ok: !halt && steps.every(s => s.code === 0),
  台数: `${before.stations} → ${after.stations}`,
  实测能播: `${before.proven} → ${after.proven}`,
  顺播: `${before.smooth} → ${after.smooth}`,
  缓冲撑住: `${before.flaky} → ${after.flaky}`,
  分钟: Math.round(steps.reduce((a, s) => a + s.secs, 0) / 60),
  halt,
  steps: steps.map(({ name, code, secs, tail }) => ({ name, code, secs, tail }))
}
fs.appendFileSync(LOG, JSON.stringify(rec) + '\n')
console.log(`\n同步${rec.ok ? '完成' : '未完全成功'}：台数 ${rec.台数}，实测能播 ${rec.实测能播}，顺播 ${rec.顺播}，靠一次失败缓冲撑住 ${rec.缓冲撑住}，共 ${rec.分钟} 分钟${halt ? '（' + halt + '）' : ''}`)
console.log(`流水账追加到 ${path.relative(ROOT, LOG)}`)
await sleep(50) // 让 stdout 冲完再退，定时任务的日志文件才好收尾
process.exit(rec.ok ? 0 : 1)
