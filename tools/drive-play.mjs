// 播放链路实测：先用 /proxy 预筛出「第一条线路就能播」的频道，再用 CDP 真点真播
// 用法：node tools/drive-play.mjs        （需先跑 npm run serve）
//       BASE=http://127.0.0.1:8080/ node tools/drive-play.mjs
import { spawn } from 'child_process'
import fs from 'fs'
import path from 'path'

const BASE = process.env.BASE || 'http://127.0.0.1:8080/'
const EDGE = process.env.EDGE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const PORT = Number(process.env.PORT || 9334)
const OUT = '.tmp-drive'
const origin = new URL(BASE).origin

const sleep = ms => new Promise(r => setTimeout(r, ms))
let fails = 0
const ok = (cond, label, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${label}${extra ? ' — ' + extra : ''}`)
  if (!cond) fails++
}

fs.mkdirSync(OUT, { recursive: true })

// ---------- 1. 预筛线路 ----------
const stations = JSON.parse(fs.readFileSync('public/data/stations.json', 'utf8'))

function proxyUrl(s) {
  const u = new URL(s.url, BASE)
  if (u.origin === origin) return u.href
  const q = new URLSearchParams({ u: s.url })
  if (s.ua) q.set('ua', s.ua)
  if (s.ref) q.set('ref', s.ref)
  return `${origin}/proxy?${q}`
}

async function probeLine(stream) {
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), 24000) // 有的源要跳两三跳 CDN 才出清单
  let text = ''
  try {
    const res = await fetch(proxyUrl(stream), { signal: ac.signal })
    if (!res.ok) return false
    text = (await res.text()).slice(0, 6000)
  } catch {
    return false
  } finally {
    clearTimeout(t)
  }
  if (!/^\s*#EXTM3U/.test(text)) return false
  // 带 ENDLIST 的是回放/已播到头：起得来但几十秒必断，不适合实测直播链路
  if (/#EXT-X-ENDLIST/i.test(text)) return false
  // 清单出得来、分片 404 的源一大堆，所以两片都要出字节；但只读前缀就收手：
  // 跨境 GSLB 一片 4MB、本机每秒两百 KB，按整片下载去卡会把真能播的源全筛掉。
  // 预筛只负责挑候选，能不能连续播由后面浏览器里 readyState/currentTime 说了算
  const segs = text.split(/\r?\n/).map(s => s.trim()).filter(s => s.startsWith('/proxy?')).slice(0, 2)
  if (!segs.length) return false
  const got = await Promise.all(segs.map(async s => {
    try {
      const res = await fetch(origin + s, { signal: AbortSignal.timeout(15000) })
      if (!res.ok) return 0
      const parts = []
      let n = 0
      try {
        for await (const c of res.body) {
          parts.push(c)
          n += c.length
          if (n >= 96000) break
        }
      } catch { /* 分片读到一半断了也没关系，攒下的字节够判活了 */ }
      if (n < 24000) return 0
      if (/^\s*</.test(Buffer.concat(parts, 256).toString('utf8'))) return 0
      return n
    } catch {
      return 0
    }
  }))
  return got.every(n => n > 0) ? { levels: (text.match(/#EXT-X-STREAM-INF/g) || []).length } : false
}

// 中央台/卫视优先，线路少的先测（失败也快）
// WANT=浙江卫视 node tools/drive-play.mjs  —— 只测指定台，验证某条线路时用这个
const WANT = process.env.WANT || ''
const queue = stations
  .filter(s => s.streams.length && /\.m3u8/i.test(s.streams[0].url))
  .filter(s => !WANT || s.name.includes(WANT))
  .sort((a, b) => (a.group === 'oversea' ? 1 : 0) - (b.group === 'oversea' ? 1 : 0)
    || a.streams.length - b.streams.length)

const results = new Map() // stationId -> [bool, ...]
async function probeStation(st) {
  const lines = await Promise.all(st.streams.slice(0, 4).map(probeLine))
  results.set(st.id, lines)
  return lines
}

let goodFirst = null // 第 0 条线路就能播
let goodBackup = null // 第 0 条不行、后面有能播的
let goodMulti = null // 多码率：清晰度切换必须真点一次，出过 currentLevel 越界的事故
const MAX_PROBE = 156 // 预筛上限，够找几类样本就收手
const CONCURRENCY = 12
for (let i = 0; i < Math.min(MAX_PROBE, queue.length) && (!goodFirst || !goodBackup || !goodMulti); i += CONCURRENCY) {
  const wave = queue.slice(i, i + CONCURRENCY)
  await Promise.all(wave.map(st => probeStation(st).then(lines => {
    if (!goodFirst && lines[0]) goodFirst = st
    if (!goodBackup && !lines[0] && lines.some(Boolean)) goodBackup = st
    if (!goodMulti && lines[0] && lines[0].levels > 1) goodMulti = st
  })))
  process.stdout.write(`\r预筛 ${results.size}/${queue.length} 个频道…`)
}
console.log('')
ok(!!goodFirst, '预筛：找到首条线路可用的频道', goodFirst ? `${goodFirst.name} (${goodFirst.id})` : '')
ok(!!goodBackup, '预筛：找到首条线路失效但有备用线路的频道', goodBackup ? `${goodBackup.name} (${goodBackup.id})` : '')
console.log(goodMulti ? `预筛：多码率样本 ${goodMulti.name} (${goodMulti.id})` : '预筛：没找到多码率样本，清晰度切换将 SKIP')
if (!goodFirst) { console.log('没有可用线路，跳过浏览器实测'); process.exit(1) }

// ---------- 2. CDP 驱动 Edge ----------
if (!fs.existsSync(EDGE)) { console.log('找不到 Edge：' + EDGE); process.exit(1) }
const chrome = spawn(EDGE, [
  '--headless', '--disable-gpu', '--no-sandbox',
  `--user-data-dir=${path.resolve('.tmp-drive/profile')}`,
  `--remote-debugging-port=${PORT}`,
  '--window-size=1440,900',
  'about:blank'
], { stdio: 'ignore' })
chrome.unref()

const target = await (async () => {
  for (let i = 0; i < 40; i++) {
    try {
      const j = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      const page = j.find(t => t.type === 'page')
      if (page) return page
    } catch { /* 浏览器还没把调试端口开起来，下一轮再问 */ }
    await sleep(500)
  }
  throw new Error('no devtools target')
})()

const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })

let seq = 0
const pending = new Map()
const logs = []
ws.onmessage = e => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
  if (m.method === 'Runtime.exceptionThrown') {
    logs.push('EXCEPTION ' + JSON.stringify(m.params.exceptionDetails.exception?.description || '').slice(0, 300))
  }
  if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) {
    logs.push(m.params.type.toUpperCase() + ' ' + m.params.args.map(a => a.value ?? a.description).join(' ').slice(0, 260))
  }
}
const send = (method, params = {}) => new Promise(res => {
  const n = ++seq
  pending.set(n, res)
  ws.send(JSON.stringify({ id: n, method, params }))
})
const ev = async expression => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.result?.exceptionDetails) logs.push('EVAL-EXCEPTION ' + JSON.stringify(r.result.exceptionDetails).slice(0, 300))
  return r.result?.result?.value
}
const shot = async name => {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.result.data, 'base64'))
}
// 真实鼠标点击，才算用户手势（自动播放策略需要）
const click = async (x, y) => {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
}
const centerOf = async sel => ev(`(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
})()`)
// 目标行可能藏在面板滚动区外面，按坐标点过去会打到别处：先滚进可视区，再核对确实落在面板内
const rowCenterOf = name => ev(`(() => {
  const want = ${JSON.stringify(name)};
  const panel = document.querySelector('.panel');
  const row = [...document.querySelectorAll('.panel .row')].find(li => li.querySelector('.name')?.textContent.trim() === want);
  if (!row || !panel) return null;
  row.scrollIntoView({ block: 'center' });
  const r = row.getBoundingClientRect(), b = panel.getBoundingClientRect();
  if (r.top < b.top || r.bottom > b.bottom) return null;
  return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
})()`)
const type = (sel, value) => ev(`(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return 'no-element';
  el.value = ${JSON.stringify(value)};
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return el.value;
})()`)
const P = expr => ev(`(() => { const p = window.__player; return p ? (${expr}) : 'no-player' })()`)
const snap = async () => {
  const raw = await P(`JSON.stringify({
    station: p.station.value && p.station.value.name, status: p.status.value, line: p.line.value,
    lines: p.lineCount.value, levels: p.levels.value.length, level: p.level.value,
    fatal: p.fatal.value, message: p.message.value,
    t: p.videoEl.value && +p.videoEl.value.currentTime.toFixed(2),
    ready: p.videoEl.value && p.videoEl.value.readyState,
    paused: p.videoEl.value && p.videoEl.value.paused,
    muted: p.videoEl.value && p.videoEl.value.muted,
    volume: p.videoEl.value && +p.videoEl.value.volume.toFixed(2),
    w: p.videoEl.value && p.videoEl.value.videoWidth,
    h: p.videoEl.value && p.videoEl.value.videoHeight,
    src: p.videoEl.value && String(p.videoEl.value.currentSrc).slice(0, 60)
  })`)
  try { return JSON.parse(raw) } catch (e) { return { status: 'no-player', raw: String(raw) } }
}
const waitStatus = async (want, ms) => {
  const until = Date.now() + ms
  let last = null
  while (Date.now() < until) {
    last = await snap()
    if (want(last)) return last
    if (last.status === 'error') return last
    await sleep(700)
  }
  return last
}
// 播不起来时得知道浏览器那端到底发生了什么：状态机 + /proxy 的实际返回码
const full = o => JSON.stringify(o)
const proxyHits = async (n = 10) => ev(`JSON.stringify(
  performance.getEntriesByType('resource')
    .filter(e => e.name.indexOf('/proxy') >= 0)
    .slice(-${n})
    .map(e => [e.responseStatus, Math.round(e.duration), decodeURIComponent(e.name).slice(9, 34)])
)`)

await send('Page.enable')
await send('Runtime.enable')
// 分片请求很多，默认 250 条会把早先的 /proxy 记录挤掉
await send('Page.addScriptToEvaluateOnNewDocument', { source: 'performance.setResourceTimingBufferSize(5000)' })
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: BASE })

for (let i = 0; i < 30; i++) {
  if (await ev('!!document.querySelector(".ride")')) break
  await sleep(800)
}
ok(await ev('!!window.__player'), '播放引擎已挂载', await P('typeof p.playStation'))
console.log('原生 HLS 能力:', await ev('document.querySelector("video").canPlayType("application/vnd.apple.mpegurl") || "(无，走 hls.js MSE)"'))

// ---------- 3. 首条线路直接播起来 ----------
await type('.search input', goodFirst.name)
await sleep(1200)
let pos = await rowCenterOf(goodFirst.name)
if (!pos) { await type('.search input', goodFirst.en); await sleep(1200); pos = await rowCenterOf(goodFirst.name) }
ok(!!pos, `面板能找到频道「${goodFirst.name}」`)
if (pos) await click(pos[0], pos[1])

let s = await waitStatus(x => x.status === 'playing' || x.status === 'error', 90000)
console.log('首个状态快照:', full(s))
ok(s.status === 'playing', `${goodFirst.name} 起播`, `耗时内 line=${s.line}/${s.lines} levels=${s.levels}`)
const t0 = s.t
await sleep(4000)
const s2 = (await snap())
ok(s2.t > t0, `播放进度在推进 ${t0} -> ${s2.t}`, full(s2))
ok(s2.ready >= 3, `readyState >= 3（实际 ${s2.ready}）`, full(s2))
ok(s2.w > 0 && s2.h > 0, `解出画面 ${s2.w}x${s2.h}`, full(s2))
ok(!s2.fatal, 'hls 无 fatal 错误', s2.fatal)
const hits = JSON.parse((await proxyHits()) || '[]')
ok(hits.some(h => h[0] === 200), '流走同源 /proxy',
  `${hits.length} 条代理请求，返回码 ${[...new Set(hits.map(h => h[0]))]}`)
ok(/^blob:|^http:\/\/127\.0\.0\.1/.test(s2.src), '媒体源为 MSE blob 或同源地址', s2.src)
await shot('play-01-stage')

// ---------- 4. 关闭浮层后音频继续 ----------
const before = (await snap())
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
await sleep(1200)
const hidden = await ev('getComputedStyle(document.querySelector(".stage")).display')
ok(hidden === 'none', '浮层已隐藏', hidden)
await sleep(3500)
const after = (await snap())
ok(!after.paused && after.t > before.t, `画面关闭后仍在播 ${before.t} -> ${after.t}`, full(after))
ok(await ev('!!document.querySelector(".player")'), '底部播放条仍在')
await shot('play-02-bar')

// ---------- 5. 音量 / 静音 / 空格 ----------
const track = await ev(`(() => {
  const el = document.querySelector('.player input[type=range]');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return [Math.round(r.left), Math.round(r.width), Math.round(r.top + r.height / 2)];
})()`)
if (track) {
  const [x0, w, y] = track
  const from = Math.round(x0 + 0.8 * w) // 当前音量 0.8 的滑块位置
  const to = Math.round(x0 + 0.55 * w)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from, y })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from, y, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: to, y, button: 'left' })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to, y, button: 'left' })
}
await sleep(500)
const vol = await snap()
ok(Math.abs(vol.volume - 0.8) > 0.05 && vol.volume > 0.1 && vol.volume < 0.9, `拖动音量条生效（volume=${vol.volume}）`)
const muteBtn = await centerOf('.player .mute')
if (muteBtn) await click(muteBtn[0], muteBtn[1])
await sleep(400)
const m = (await snap())
ok(m.muted, '静音按钮置 muted')
if (muteBtn) await click(muteBtn[0], muteBtn[1])
await sleep(400)
ok(!((await snap())).muted, '再点取消静音')

// 先确保此刻真在播：卡住的流按空格是“继续播”，不能当成暂停失败
ok((await snap()).status === 'playing', '按空格前处于播放态', full(await snap()))
await ev('document.activeElement && document.activeElement.blur()')
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 })
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 })
await sleep(800)
const paused = await snap()
ok(paused.paused && paused.status === 'paused', '空格暂停', full(paused))
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 })
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 })
await sleep(1500)
ok(!(await snap()).paused, '空格恢复播放')

// ---------- 6. 清晰度切换 ----------
// 只在单码率样本上测过会漏掉这类事故：l.level 当数组下标用，currentLevel 越界直接抛
if (goodMulti && (await snap()).station !== goodMulti.name) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await sleep(900)
  await type('.search input', goodMulti.name)
  await sleep(1200)
  const mp = await rowCenterOf(goodMulti.name)
  ok(!!mp, `面板能找到多码率频道「${goodMulti.name}」`)
  if (mp) await click(mp[0], mp[1])
  await waitStatus(x => x.status === 'playing' || x.status === 'error', 90000)
  await ev('document.querySelector(".player .expand").click()')
  await sleep(1500)
}
const q0 = await snap()
if (q0.levels > 1) {
  const nLogs = logs.length
  const picked = await ev(`(() => {
    const groups = [...document.querySelectorAll('.stage .pick')]
      .map(p => [...p.querySelectorAll('button')])
      .filter(g => g.length && !/线路/.test(g[0].textContent));
    const g = groups[groups.length - 1];
    if (!g) return null;
    const el = g[g.length - 1];
    el.click();
    return [el.textContent.trim(), g.length - 2];
  })()`)
  await sleep(6000)
  const q = await snap()
  ok(!!picked && q.level === picked[1], `手动选清晰度「${picked ? picked[0] : '?'}」落到对应档位`,
    `level ${q0.level} -> ${q.level}（期望 ${picked ? picked[1] : '?'}），档位 ${q0.levels} 个`)
  ok(logs.length === nLogs, '切换清晰度没有异常', logs.slice(nLogs).join(' / ').slice(0, 220))
  ok(q.status === 'playing' && !q.paused && !q.fatal, '切换后仍在播', full(q))
  await shot('play-03-level')
} else {
  console.log(`SKIP 清晰度切换：预筛没找到多码率样本（当前 ${q0.station} levels=${q0.levels}）`)
}

// ---------- 7. 备用线路自动顺延 ----------
if (goodBackup) {
  // 面板被浮层盖着，先收起浮层再点列表
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await sleep(900)
  await type('.search input', goodBackup.name)
  await sleep(1200)
  const bp = await rowCenterOf(goodBackup.name)
  ok(!!bp, `面板能找到频道「${goodBackup.name}」`)
  if (bp) await click(bp[0], bp[1])
  s = await waitStatus(x => x.status === 'playing' && x.line > 0, 120000)
  console.log('备用线路快照:', JSON.stringify(s))
  ok(s.line > 0 && s.status === 'playing', `${goodBackup.name} 首条失效后自动切到第 ${(s.line || 0) + 1} 条线路`, s.message)
  await shot('play-04-backup')
} else {
  console.log('SKIP 备用线路顺延：预筛没找到首条失效、备用可用的频道')
}

console.log('\n=== 控制台异常 ===')
console.log(logs.length ? logs.slice(0, 25).join('\n') : '(none)')
console.log(fails ? `\n${fails} 项未通过` : '\nALL PASS')
ws.close()
process.exit(fails ? 1 : 0)
