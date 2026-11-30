// 从 iptv-org/api 拉最新的频道/线路/黑名单，落到 .tmp-research/ 供 build-data 用。
//
//   node tools/fetch-iptv-org.mjs
//
// 上游早先同时发 .csv，现在只剩 .json，而 build-data 的 parseCsv 认的是分号串起来的
// alt_names/categories，所以这里边下边转成旧格式，build-data 一行都不用改。
// iptv-org/api 是 iptv-org/iptv 的构建产物（每天重建），拉到的就是当天全量。
import fs from 'fs'
import path from 'path'

const BASE = 'https://iptv-org.github.io/api/'
const SRC = '.tmp-research'
const STAGE = path.join(SRC, 'iptv-org')

const j = f => BASE + f
// out: 写进 .tmp-research 的文件名；cols: 列顺序（数组字段用分号拼，布尔用 TRUE/FALSE）
const FILES = [
  { src: 'streams.json', out: 'streams.json', raw: true },
  { src: 'channels.json', out: 'channels.csv', cols: ['id', 'name', 'alt_names', 'network', 'owners', 'country', 'subdivision', 'city', 'categories', 'is_nsfw', 'launched', 'closed', 'replaced_by', 'website'] },
  { src: 'blocklist.json', out: 'blocklist.csv', cols: ['channel', 'reason', 'ref'] },
  { src: 'logos.json', out: 'logos.csv', cols: ['channel', 'feed', 'in_use', 'tags', 'width', 'height', 'format', 'url'] },
  { src: 'countries.json', out: 'countries.csv', cols: ['name', 'code', 'languages', 'flag'] },
  { src: 'categories.json', out: 'categories.csv', cols: ['id', 'name', 'description'] },
  { src: 'cities.json', out: 'cities.csv', cols: ['country', 'subdivision', 'code', 'name', 'wikidata_id'] }
]

function csvCell(v) {
  const s = Array.isArray(v) ? v.join(';') : v == null ? '' : String(v)
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
}
const toCsv = (rows, cols) => cols.join(',') + '\n' +
  rows.map(r => cols.map(c => csvCell(r[c])).join(',')).join('\n') + '\n'

async function pull(url, tries = 3) {
  let last = ''
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120000), headers: { 'user-agent': 'Mozilla/5.0' } })
      if (!res.ok) { last = 'HTTP ' + res.status; continue }
      return await res.text()
    } catch (e) {
      last = (e.name === 'TimeoutError' ? '超时' : String(e.cause?.code || e.message)).slice(0, 40)
      await new Promise(r => setTimeout(r, 1500 * (i + 1)))
    }
  }
  throw new Error(last)
}

fs.mkdirSync(STAGE, { recursive: true })
const got = []
// 一个文件没下来就整批不落地：只换了 channels 没换 streams 会让线路对不上频道
for (const f of FILES) {
  let text
  try {
    text = await pull(j(f.src))
  } catch (e) {
    console.log(`失败 ${f.src}：${e.message}`)
    continue
  }
  const rows = JSON.parse(text)
  fs.writeFileSync(path.join(STAGE, f.src), text)
  if (!Array.isArray(rows) || !rows.length) throw new Error(`${f.src} 拿到 0 行，不像正常数据，停手不覆盖`)
  got.push({ ...f, rows })
  console.log(`抓到 ${f.src.padEnd(16)} ${(text.length / 1048576).toFixed(2)}MB ${String(rows.length).padStart(6)} 行`)
}
if (got.length !== FILES.length) {
  console.log(`\n只拿到 ${got.length}/${FILES.length} 个文件，本次不落地（旧数据继续用）`)
  process.exit(1)
}

const report = []
for (const f of got) {
  const out = path.join(SRC, f.out)
  const prev = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : ''
  const body = f.raw ? JSON.stringify(f.rows) : toCsv(f.rows, f.cols)
  fs.writeFileSync(out, body)
  // 旧 streams.json 是压成一行的 JSON，按换行数统计会得到 -1
  const prevRows = f.raw
    ? (prev ? JSON.parse(prev).length : 0)
    : (prev ? (prev.match(/\n/g) || []).length - 1 : 0)
  report.push({ 文件: f.out, 行数: f.rows.length, 旧行数: prevRows, 体积: (body.length / 1048576).toFixed(2) + 'MB' })
}
console.log('\n' + report.map(r => `${r.文件.padEnd(15)} ${String(r.行数).padStart(6)} 行（原 ${String(r.旧行数).padStart(6)}）${r.体积}`).join('\n'))

// 线路按 url 去重后才是探针要跑的活；顺便和旧 dump 比个增量，好知道这次真拿到新源没有
const streams = got.find(f => f.src === 'streams.json').rows
const channels = got.find(f => f.src === 'channels.json').rows
const seen = new Set()
const fresh = []
for (const s of streams) {
  if (!s.url || !/^https?:\/\//i.test(s.url) || seen.has(s.url)) continue
  seen.add(s.url)
  fresh.push(s)
}
const geo = streams.filter(s => (s.labels || []).includes('Geo-blocked')).length
const not247 = streams.filter(s => (s.labels || []).includes('Not 24/7')).length
const byCountry = {}
for (const c of channels) byCountry[c.country] = (byCountry[c.country] || 0) + 1
// 频道 id 的国家后缀是小写（CCTV1.cn），按大写比会一条都数不到
const stByCh = new Map()
for (const s of streams) if (s.channel) stByCh.set(s.channel, (stByCh.get(s.channel) || 0) + 1)
const linesOf = iso => [...stByCh.entries()].filter(([id]) => id.slice(id.lastIndexOf('.') + 1).toUpperCase() === iso)
  .reduce((a, [, n]) => a + n, 0)
console.log(`\n线路 ${streams.length} 条（去重 ${fresh.length}），带频道 ${stByCh.size} 个，无频道 ${streams.filter(s => !s.channel).length} 条`)
console.log(`上游标记：Geo-blocked ${geo}，Not 24/7 ${not247}`)
console.log(`中国频道 ${byCountry.CN || 0} 个、线路 ${linesOf('CN')} 条；美国 ${byCountry.US || 0} 个、线路 ${linesOf('US')} 条`)
fs.writeFileSync(path.join(STAGE, 'uptodate.json'), JSON.stringify({ at: Date.now(), urls: fresh.length, geo, not247, cn: linesOf('CN') }, null, 1))

// 探针缓存按 url 走，新 url 列出来给 probe-quality 补测
let known = {}
try { known = JSON.parse(fs.readFileSync(path.join(SRC, 'quality.json'), 'utf8')) } catch { /* 首轮还没有实测缓存 */ }
const todo = fresh.filter(s => !known[s.url])
fs.writeFileSync(path.join(SRC, 'iptv-new.json'), JSON.stringify(todo.map(s => ({ url: s.url, ua: s.user_agent || undefined, ref: s.referrer || undefined })), null, 0))
console.log(`其中本机没测过的 ${todo.length} 条 → .tmp-research/iptv-new.json（STATIONS=... node tools/probe-quality.mjs --all）`)
