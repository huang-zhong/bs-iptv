// 线路实测：不信标题里的 1080p，只信真正拉回来的清单和分片。
// 结果写 .tmp-research/quality.json，tools/build-data.mjs 读它来排线路、剔死源。
//
//   node tools/probe-quality.mjs            增量（只补没测过或上次失败的）
//   node tools/probe-quality.mjs --all      全量重测
//   node tools/probe-quality.mjs --limit 300  先测前 300 条
//   node tools/probe-quality.mjs --budget 5400  最多跑 90 分钟，到点收工（定时任务用，防被超时硬杀）
import fs from 'fs'
import path from 'path'

const OUT = '.tmp-research/quality.json'
const CONCURRENCY = Number(process.env.CONC || 12)
const MANIFEST_MS = 12000
const SEG_MS = 8000
const ALL = process.argv.includes('--all')
// 只补没测过的：上一轮判死的绝大多数是省内网关机，重测一遍还是一个连接被掐，白等一小时
const NEW = process.argv.includes('--new')
const LIMIT = Number((process.argv.find(a => a.startsWith('--limit')) || '').split('=')[1] || (process.argv[process.argv.indexOf('--limit') + 1] || 0))
const BUDGET = Number((process.argv.find(a => a.startsWith('--budget')) || '').split('=')[1] || 0)
const DEADLINE = BUDGET ? Date.now() + BUDGET * 1000 : 0
const FRESH = 12 * 3600 * 1000 // 12 小时内测过的活源不重复打扰

// 想单独测一批候选线路（比如新找的跨境卫视源）时，用 STATIONS=xxx.json 指过去
const FILE = process.env.STATIONS || 'public/data/stations.json'
const stations = JSON.parse(fs.readFileSync(FILE, 'utf8'))
const quality = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {}

// 待测清单：stations.json 里所有线路（探针要跑在扩源之后的数据集上）
const hostOf = u => { try { return new URL(u).hostname.replace(/^\[|\]$/g, '') } catch { return u } }
// 私网 / 组播 / 保留段：联通、电信 IPTV 的回源地址大量是 10.x、172.16-31.x、239.x，
// 普通宽带连路由都没有，发包只会白等两轮超时（每条近一分半，纯烧预算）。
// --all 是全量重测（比如换进了运营商内网），那时才真去发一次包。
const INTRANET = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|127\.|169\.254\.|22[4-9]\.|2[3-5]\d\.|(f[cd]|fe[89ab]|ff)[0-9a-f]*:|::1)/i
const isIntranet = h => INTRANET.test(h)
// transient 要留着：build 阶段非偶发失败算硬死，整个台一条不剩就被砍掉，
// 「仅运营商内网可播」这个徽标也就没地方挂了
const intranetVerdict = () => ({
  live: false, transient: true, intranet: true, height: 0, bitrate: 0, levels: 0, ttfb: 0,
  segMs: 0, segs: 0, endlist: false, label: '', thr: 0, rt: false, size: 0, segHost: '',
  note: '连不上:私网/组播地址，本机无路由', at: Date.now()
})
const todo = []
let nLocal = 0
for (const s of stations) {
  for (const st of s.streams) {
    const prev = quality[st.url]
    if (NEW && prev) continue
    if (!ALL && prev && prev.live && Date.now() - prev.at < FRESH) continue
    if (!/^https?:\/\//i.test(st.url)) continue
    if (!ALL && isIntranet(hostOf(st.url))) {
      if (!prev || !prev.intranet) { quality[st.url] = intranetVerdict(); nLocal++ }
      continue
    }
    todo.push({ url: st.url, ua: st.ua, ref: st.ref })
  }
}
// 去重：同一个镜像在好几个频道里复用，测一次就够
const seen = new Set()
const jobs = todo.filter(j => !seen.has(j.url) && seen.add(j.url))
// 没测过的排最前：新加的源当天就能出结论，别被上万条旧结论的复测挤掉名额
// 偶发失败要排在硬死前面：出口网络差的那一小时会把上千条好端端的活源翻成「连不上」，
// 跟 403、域名失效那种一起压在队尾的话，一轮 1500 条根本轮不到复测，一次误判得背好几天
const prio = j => {
  const p = quality[j.url]
  if (!p) return 0
  if (p.live) return 1
  if (p.intranet) return 4 // 已经免发包判内网的，--all 时也垫底，别占正常线路的预算
  return p.transient ? 2 : 3
}
jobs.sort((a, b) => prio(a) - prio(b))
// 但「没测过的全排前面」会饿死复测：待测池常年四千多条，每晚三千名额全给了开荒，
// 活源一等等一个月。中转源（尤其国内台那批）寿命按小时计，41 小时前的「实测能播」
// 早就死了，用户点开只能看到黑屏。所以名额切开：六成从最老的活源开始复测，四成开荒
const RETEST_SHARE = Number(process.env.RETEST_SHARE || 0.6)
if (LIMIT) {
  const live = jobs.filter(j => quality[j.url]?.live).sort((a, b) => quality[a.url].at - quality[b.url].at)
  const quota = Math.min(live.length, Math.round(LIMIT * RETEST_SHARE))
  const picked = live.slice(0, quota)
  const taken = new Set(picked.map(j => j.url))
  const rest = jobs.filter(j => !taken.has(j.url))
  jobs.length = 0
  jobs.push(...picked, ...rest.slice(0, LIMIT - picked.length))
  console.log(`名额分配：复测过期活源 ${picked.length}，开荒/其他 ${Math.min(rest.length, LIMIT - picked.length)}`)
}

// 同一个镜像同时开十几条连接会被直接 RST，上一轮就把安徽卫视这类活源误判成死源。
// 把同主机的任务在队列里错开，worker 就不会同时撞到同一个源站。
function spreadHosts(list) {
  const by = new Map()
  for (const j of list) {
    const h = hostOf(j.url)
    if (!by.has(h)) by.set(h, [])
    by.get(h).push(j)
  }
  const out = []
  while (by.size) {
    for (const [h, arr] of by) {
      out.push(arr.shift())
      if (!arr.length) by.delete(h)
    }
  }
  return out
}
const spread = spreadHosts(jobs)
jobs.length = 0
jobs.push(...spread)
console.log(`待测 ${jobs.length} 条线路（已缓存 ${Object.keys(quality).length} 条），并发 ${CONCURRENCY}，同主机已错峰${nLocal ? `，私网/组播 ${nLocal} 条直接判内网（未发包）` : ''}`)

const sleep = ms => new Promise(r => setTimeout(r, ms))

function headersFor(j, base) {
  const h = {
    'user-agent': j.ua || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
    referer: j.ref || base || new URL(j.url).origin + '/',
    accept: '*/*'
  }
  return h
}

async function get(url, headers, ms) {
  const res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(ms) })
  return res
}

// 分片只读前缀就算数。跨境边缘节点每秒才 60KB，一片 4MB 要下整整一分钟，
// 按「整片必须在 8 秒内落袋」去卡，安徽卫视、浙江卫视这类真能播的跨境源会被全数判死。
// 码率改从 content-length 推，前缀只用来验同步字节和量网速。
const SEG_CAP = Number(process.env.SEGCAP || 400000)
async function grabSeg(url, headers, ms, cap) {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), ms)
  const s0 = Date.now()
  const parts = []
  let bytes = 0
  try {
    const res = await fetch(url, { headers, redirect: 'follow', signal: ac.signal })
    if (!res.ok) return { status: res.status }
    let full = Number(res.headers.get('content-length') || 0)
    try {
      for await (const c of res.body) {
        parts.push(c)
        bytes += c.length
        if (bytes >= cap) break
      }
    } catch (e) {
      if (e.name !== 'AbortError') throw e // 到点了，前缀够了就收工
    }
    return { status: 200, head: Buffer.concat(parts), bytes, full, took: Date.now() - s0, url: res.url || url }
  } catch (e) {
    return { status: 0, err: (e.name === 'TimeoutError' ? '连不上' : '挂了') + ':' + String(e.cause?.code || e.message).slice(0, 30) }
  } finally {
    clearTimeout(timer)
  }
}

const TIERS = [2160, 1440, 1080, 720, 576, 480, 360, 288, 240]
const tierOf = h => {
  if (!h) return ''
  let best = TIERS[0]
  for (const t of TIERS) if (Math.abs(t - h) < Math.abs(best - h)) best = t
  return best + 'p'
}

// TS 每 188 字节一个 0x47 同步字节，fMP4 看 ftyp；拿到 HTML/JSON 错误页就都不像
function looksMedia(buf) {
  if (!buf.length) return false
  if (buf.subarray(0, 16).includes(Buffer.from('ftyp'))) return true
  for (let i = 0; i < Math.min(buf.length, 188 * 4); i += 188) if (buf[i] === 0x47) return true
  return false
}

async function probe(j) {
  const out = { live: false, height: 0, bitrate: 0, levels: 0, ttfb: 0, segMs: 0, segs: 0, endlist: false, label: '', note: '', thr: 0, rt: false, size: 0, segHost: '' }
  let text = ''
  let finalUrl = j.url
  const at = Date.now()
  let res
  try {
    res = await get(j.url, headersFor(j), MANIFEST_MS)
  } catch (e) {
    out.note = (e.name === 'TimeoutError' ? '清单超时' : '连不上') + ':' + String(e.cause?.code || e.cause?.message || e.message).slice(0, 40)
    return out
  }
  out.ttfb = Date.now() - at
  try {
    if (!res.ok) { out.note = '清单 ' + res.status; return out }
    finalUrl = res.url || j.url
    text = (await res.text()).slice(0, 400000)
  } catch (e) {
    out.note = '清单读失败:' + String(e.message || e).slice(0, 40)
    return out
  }
  if (!/^\s*#EXTM3U/.test(text)) {
    out.note = /^</.test(text) ? '拿到 HTML，反盗链' : '不是清单'
    return out
  }
  out.endlist = /#EXT-X-ENDLIST/i.test(text)
  const variants = [...text.matchAll(/#EXT-X-STREAM-INF:([^\n]*)\n+([^\n#][^\n]*)/gi)]
  out.levels = variants.length
  let target = null
  if (variants.length) {
    // 主清单里描述尺寸的属性是 RESOLUTION=WxH，没有 HEIGHT=
    const bwOf = m => Number((m[1].match(/BANDWIDTH=(\d+)/i) || [])[1] || 0)
    const hOf = m => Number((m[1].match(/RESOLUTION=\d+x(\d+)/i) || [])[1] || 0)
    // 取最高码率的那一档来测分片，这才是用户会看到的画质
    const best = variants.reduce((a, b) => (bwOf(b) > bwOf(a) ? b : a))
    out.height = hOf(best)
    target = best[2].trim()
  } else {
    target = null
  }
  const playUrl = target ? new URL(target, finalUrl).href : finalUrl
  let playText = text
  if (target) {
    try {
      const r2 = await get(playUrl, headersFor(j, finalUrl), MANIFEST_MS)
      if (!r2.ok) { out.note = '子清单 ' + r2.status; return out }
      playText = await r2.text()
      if (!/#EXT-X-STREAM-INF/i.test(playText)) out.endlist = out.endlist || /#EXT-X-ENDLIST/i.test(playText)
    } catch (e) {
      out.note = '子清单拉取失败'
      return out
    }
  }
  const segs = playText.split(/\r?\n/).map(x => x.trim()).filter(x => x && !x.startsWith('#'))
  if (!segs.length) { out.note = '清单里没有分片'; return out }
  // 取尾部倒数第 2、3 片：最后一片多半还在写，容易拿到半截
  const picks = segs.length > 3 ? segs.slice(-3, -1) : segs.slice(0, 2)
  const dur = Number((playText.match(/#EXT-X-TARGETDURATION:(\d+(?:\.\d+)?)/i) || [])[1] || 0)
  let bytes = 0
  let took = 0
  let got = 0
  let one = 0 // 单片实际大小，content-length 给的，比前缀准
  let whole = true
  for (const spec of picks) {
    const su = new URL(spec, playUrl).href
    const r = await grabSeg(su, headersFor(j, playUrl), SEG_MS, SEG_CAP)
    if (r.err) { out.note = '分片' + r.err; break }
    if (r.status && r.status !== 200) { out.note = '分片 ' + r.status; break }
    if (!looksMedia(r.head)) { out.note = r.bytes ? '分片不是媒体数据' : '分片读不到数据'; break }
    bytes += r.bytes
    took += r.took
    one = r.full || one
    if (r.full && r.bytes < r.full) whole = false
    out.segHost = (() => { try { return new URL(r.url).hostname } catch { return '' } })()
    got++
  }
  if (!got) return out
  out.segs = got
  out.segMs = Math.round(took / got)
  // content-length 是整片大小，前缀截断了也照样能算码率；只有拿不到长度且整片读完了才用前缀估
  const real = one || (whole ? bytes / got : 0)
  if (dur && real) out.bitrate = Math.round(real / dur * 8) // bps
  out.size = Math.round(real || 0)
  if (took) out.thr = Math.round(bytes / took) // KB/s，本机到这台源站的实测吞吐
  if (out.bitrate) out.rt = out.thr * 8000 >= out.bitrate // 这个网速撑不撑得起实时播
  // 直播 H.264 大致 2M≈720p、800k≈480p。标称尺寸要是跑不到这个码率，按实测码率定档，
  // 上游写在清单里的 RESOLUTION 本来就是从标题抠的，不能照抄
  const guess = out.bitrate >= 15e6 ? 2160 : out.bitrate >= 6e6 ? 1080 : out.bitrate >= 1.8e6 ? 720 : out.bitrate >= 0.7e6 ? 480 : 360
  if (!out.height) {
    if (dur) { out.height = guess; out.note = '按码率推断档位' }
  } else if (dur && guess * 1.6 < out.height) {
    out.note = '标称尺寸达不到实测码率，按码率定档'
    out.height = guess
  }
  out.live = true
  out.label = out.height ? tierOf(out.height) : ''
  if (out.endlist) out.note = (out.note ? out.note + ' / ' : '') + '带 ENDLIST（回放源）'
  return out
}

let done = 0
const t0 = Date.now()
// 边跑边落盘，build-data 随时可能来读：先写临时文件再改名，免得读到半截 JSON
// 落盘前把磁盘上的记录并回来：可能有另一个探针进程也在写，直接覆盖会把它测出来的新结果冲掉
// （今天就踩过：两个进程并发跑，1130 条已经翻活的线路被后写的那份旧副本抹掉了）
const flush = () => {
  try {
    const disk = JSON.parse(fs.readFileSync(OUT, 'utf8'))
    for (const [u, v] of Object.entries(disk)) {
      if (!quality[u] || (quality[u].at || 0) < (v.at || 0)) quality[u] = v
    }
  } catch { /* 还没有这个文件，首轮全量重测就是这样 */ }
  fs.writeFileSync(OUT + '.tmp', JSON.stringify(quality))
  fs.renameSync(OUT + '.tmp', OUT)
}

// 连接级与 5xx 大概率是被并发挤掉的，不配直接判死
const TRANSIENT = /ECONNRESET|UND_ERR_SOCKET|UND_ERR_CONNECT|超时|读失败|清单 (?:500|502|503|504)|子清单拉取失败|探针异常|分片挂了|分片读不到数据/

async function worker() {
  for (;;) {
    if (DEADLINE && Date.now() > DEADLINE) return
    const j = jobs.shift()
    if (!j) return
    let r
    try {
      r = await probe(j)
    } catch (e) {
      r = { live: false, height: 0, bitrate: 0, levels: 0, ttfb: 0, segMs: 0, segs: 0, endlist: false, label: '', note: '探针异常:' + String(e.message || e).slice(0, 60) }
    }
    if (!r.live && TRANSIENT.test(r.note || '') && !j.retry) {
      jobs.push({ ...j, retry: true })
      await sleep(2500)
      continue
    }
    if (!r.live && TRANSIENT.test(r.note || '')) r.transient = true
    // 一次失败不算死：把上次实测的档位留在 lastLive 里，build 阶段照旧当活源排名。
    // 出口网络抖一小时能打成百上千条「连不上」，一次失败就降级，界面当天就得空一半；
    // 连着两轮都连不上（strikes ≥ 2）才真掉出去，见 build-data 的 GRACE_H
    const prev = quality[j.url]
    if (!r.live && r.transient && prev) {
      const last = prev.live
        ? { at: prev.at, height: prev.height, bitrate: prev.bitrate, label: prev.label, rt: prev.rt }
        : prev.lastLive
      if (last) { r.lastLive = last; r.strikes = (prev.strikes || 0) + 1 }
    }
    r.at = Date.now()
    quality[j.url] = r
    done++
    if (done % 25 === 0) {
      const live = Object.values(quality).filter(v => v.live).length
      const left = jobs.length
      const rate = done / ((Date.now() - t0) / 1000)
      process.stdout.write(`\r已测 ${done} 条，可用 ${live}/${Object.keys(quality).length}，剩 ${left}，${rate.toFixed(1)} 条/秒，约 ${Math.round(left / Math.max(rate, 0.01))}s 后结束   `)
      flush()
    }
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, worker))
flush()
if (jobs.length) console.log(`时间预算用完，剩 ${jobs.length} 条留给下一轮`)

const all = Object.values(quality)
const live = all.filter(v => v.live)
const byLabel = {}
for (const v of live) byLabel[v.label || '?'] = (byLabel[v.label || '?'] || 0) + 1
console.log(`\n实测完成：${live.length}/${all.length} 条线路真能播（${(live.length / all.length * 100).toFixed(0)}%）`)
console.log('档位分布', byLabel)
const slow = live.filter(v => v.ttfb > 3000).length
console.log(`清单首字节 >3s 的 ${slow} 条；分片 >3s 的 ${live.filter(v => v.segMs > 3000).length} 条`)
console.log(`本机网速撑得起实时的 ${live.filter(v => v.rt).length} 条，跑不满码率的 ${live.filter(v => v.live && v.bitrate && !v.rt).length} 条`)
const nUnroutable = all.filter(v => v.intranet).length
console.log(`回放源 ${all.filter(v => v.endlist).length} 条；死源 ${all.filter(v => !v.live).length} 条（其中私网/组播 ${nUnroutable} 条未发包，重试后仍不通的偶发失败 ${all.filter(v => v.transient && !v.intranet).length} 条）`)
console.log(`写入 ${path.normalize(OUT)}`)
