import fs from 'fs'

const stations = JSON.parse(fs.readFileSync('public/data/stations.json', 'utf8'))
const urls = []
for (const s of stations) {
  for (const st of s.streams) {
    if (/\.m3u8(\?|$)/i.test(st.url || '')) urls.push({ id: s.id, cn: s.country, url: st.url, ua: st.ua })
  }
}
// 优先测国内源（cn.m3u 来的）+ 随机海外样本
const cn = urls.filter(u => u.cn === 'CN')
const rest = urls.filter(u => u.cn !== 'CN')
for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1));[rest[i], rest[j]] = [rest[j], rest[i]] }
const sample = [...cn.slice(0, 25), ...rest.slice(0, 35)]
console.log('probing', sample.length, 'of', urls.length, 'm3u8 urls')

const stat = { ok: 0, timeout: 0, dns: 0, tls: 0, closed: 0, http4xx5xx: 0 }
const acao = { yes: 0, no: 0 }
const okSamples = []

await Promise.all(sample.map(async p => {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 6000)
  try {
    const r = await fetch(p.url, { signal: ctrl.signal, headers: { 'User-Agent': p.ua || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } })
    clearTimeout(timer)
    if (r.status >= 400) { stat.http4xx5xx++; return }
    stat.ok++
    const h = r.headers.get('access-control-allow-origin')
    acao[h ? 'yes' : 'no']++
    okSamples.push({ id: p.id, cn: p.cn, status: r.status, acao: h || null, ct: r.headers.get('content-type'), uaNeeded: !!p.ua })
    try { await r.body?.cancel() } catch { /* 连接早断了没什么可取消的，不影响这条的结论 */ }
  } catch (e) {
    clearTimeout(timer)
    const m = String(e.cause?.message || e.message)
    if (e.name === 'AbortError') stat.timeout++
    else if (m.includes('ENOTFOUND') || m.includes('EAI_AGAIN')) stat.dns++
    else if (m.includes('TLS') || m.includes('SSL')) stat.tls++
    else stat.closed++
  }
}))

console.log('\n结果统计', JSON.stringify(stat))
console.log('CORS 头', JSON.stringify(acao))
console.log('\n可用样本:')
for (const s of okSamples.slice(0, 20)) console.log(' ', s.cn, s.id, s.status, 'ACAO=' + (s.acao || 'none'), '|', s.ct, s.uaNeeded ? '| 需自定义UA' : '')
