// GeoNames cities500（全球 500 人以上居民点）→ 海外台的落点字典。
// iptv-org 的 cities.csv 只有国名/区划名，没有坐标，海外台只能按国家质心撒点，
// 于是一堆台落进了海里。有这本字典，「Globo Rio」就落在里约，不是巴西内陆。
//
//   node tools/build-world-geo.mjs        读 .tmp-research/cities500.txt
//   下载：curl -o .tmp-research/cities500.zip https://download.geonames.org/export/dump/cities500.zip
//         unzip -o .tmp-research/cities500.zip -d .tmp-research
import fs from 'fs'

const SRC = '.tmp-research/cities500.txt'
const OUT = '.tmp-research/world-cities.json'
const MIN_POP = 1000 // 500 人的村子重名太多，匹配上只会帮倒忙
const TOP_N = 60 // 每国兜底用的大城市数量

// 「São Paulo」在台标里常写成 Sao Paulo / SAOPAULO，三种都得认
const fold = s => String(s || '')
  .normalize('NFD')
  .replace(/[̀-ͯ]/g, '')
  .toLowerCase()
  .replace(/[^a-z0-9 ]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()

const byCountry = new Map()
const best = new Map() // "CC|key" → rec
let rows = 0
for (const line of fs.readFileSync(SRC, 'utf8').split('\n')) {
  if (!line) continue
  const c = line.split('\t')
  if (c.length < 15) continue
  const pop = Number(c[14]) || 0
  if (pop < MIN_POP) continue
  const lat = Number(c[4])
  const lng = Number(c[5])
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
  const cc = c[8]
  if (!cc || cc.length !== 2) continue
  rows++
  const name = c[2] || c[1]
  const rec = { lat, lng, name, pop }
  const list = byCountry.get(cc) || []
  if (!list.some(x => x.name === name)) list.push(rec)
  if (list.length > 400) list.sort((a, b) => b.pop - a.pop)
  byCountry.set(cc, list)

  const words = new Set([fold(c[2]), fold(c[1])])
  // 台标里写的是「New York」这种最short的形式，可 GeoNames 的别名按字母序排，
  // 前几条全是越南语盖尔语——所以取拉丁写法里最短的那批，而不是头六个
  const alts = (c[3] || '').split(',').filter(x => /^[A-Za-zÀ-ÿ ]{4,}$/.test(x)).map(fold)
  for (const f of alts.sort((a, b) => a.length - b.length).slice(0, 12)) words.add(f)
  for (const w of [...words]) {
    const s = w.replace(/ (city|town|township|village|municipality|metro)$/, '')
    if (s !== w && s.length > 3) words.add(s)
  }
  for (const w of words) {
    if (w.length < 4) continue
    for (const k of [w, w.replace(/ /g, '')]) {
      const key = cc + '|' + k
      const cur = best.get(key)
      if (!cur || rec.pop > cur.pop) best.set(key, rec)
    }
  }
}

const keys = {}
for (const [k, r] of best) keys[k] = [Math.round(r.lat * 10000) / 10000, Math.round(r.lng * 10000) / 10000, r.name, r.pop]
const top = {}
for (const [cc, list] of byCountry) {
  top[cc] = list.sort((a, b) => b.pop - a.pop).slice(0, TOP_N)
    .map(r => [Math.round(r.lat * 10000) / 10000, Math.round(r.lng * 10000) / 10000, r.name])
}
fs.writeFileSync(OUT, JSON.stringify({ keys, top }))
console.log('居民点', rows, '行，匹配词条', Object.keys(keys).length, '，国家', Object.keys(top).length, '，', (fs.statSync(OUT).size / 1048576).toFixed(1) + 'MB')
for (const cc of ['US', 'BR', 'MX', 'AR']) console.log('  ', cc, (top[cc] || []).slice(0, 6).map(x => x[2]).join(' '))
for (const k of ['US|new york', 'BR|sao paulo', 'MX|guadalajara', 'AR|cordoba', 'US|springfield']) console.log('  ', k, keys[k] || '缺')
