// GeoNames 的 CN.txt（alternatenames 里有简体中文名）→ 中文地名坐标字典。
// 地方台的名字基本都是「地名 + 频道类型」，有这本字典才落得下点。
//
//   node tools/build-cn-geo.mjs            读 .tmp-research/CN.txt
//   下载：curl -o .tmp-research/CN.zip https://download.geonames.org/export/dump/CN.zip && unzip .tmp-research/CN.zip
//
// 顺带产出 cn-geo-py.json（拼音 → 坐标）：iptv-org 的地方台 id 就是拼音，
// DunhuangTV 得落在敦煌，不能因为「属于甘肃」就堆到兰州。
import fs from 'fs'

const SRC = '.tmp-research/CN.txt'
const OUT = '.tmp-research/cn-geo.json'
const OUT_PY = '.tmp-research/cn-geo-py.json'
const MIN_POP = 3000 // 村庄名和县城乡镇重名的太多，只收到建制镇一级

const CJK = /[一-鿿]/
// 权重高的类型优先：同一个中文名既是县又是村时，要县的那个坐标
const CODE_W = { ADM1: 6, ADM2: 5, ADM3: 4, ADM4: 3, PPLA: 3, PPLA2: 3, PPLA3: 2, PPLA4: 2, PPLC: 3, PPL: 1, PPLX: 1, STLMT: 1 }
// 地名后缀：既用来剥出「安吉县」→「安吉」，也用来判断一个别名是不是行政名
const SUFFIX = ['维吾尔自治区', '特别行政区', '自治州', '自治县', '地区', '盟', '林区', '省', '市', '区', '县', '旗', '乡', '镇']

const strip = n => {
  for (const s of SUFFIX) if (n.length > s.length + 1 && n.endsWith(s)) return n.slice(0, -s.length)
  return n
}

const best = new Map()
const bestPy = new Map()
// 两字名 + 没人口的村/镇级地名基本都会撞进栏目词里（河南有个民生乡，吉林有个文化镇，
// 四川有个视高镇），而台名「聊城民生」「凤凰卫视高清」正是被它们劫走的。
// 县以上（ADM1/ADM2/ADM3）不动：行政区的 population 本来就是 0，阳新县这种还得留。
const put = (name, rec) => {
  if (!name || name.length < 2 || name.length > 12) return
  if (name.length === 2 && !rec.pop && /^(ADM4|PPLX?$|PPLF$|STLMT$)/.test(rec.code)) return
  const cur = best.get(name)
  if (!cur || rec.w > cur.w || (rec.w === cur.w && rec.pop > cur.pop)) best.set(name, rec)
}
// 拼音只收县以上或 5 万人以上的城镇，且至少 4 个字母：短拼音太容易撞车
const putPy = (py, rec) => {
  if (py.length < 4) return
  if (rec.w < 3 && rec.pop < 50000) return
  const cur = bestPy.get(py)
  if (!cur) {
    bestPy.set(py, rec)
    return
  }
  // 行政区的坐标常落在辖区几何中心，居民点那条才是城区：同拼音优先有人口的
  if (rec.pop > cur.pop || (rec.pop === cur.pop && rec.w > cur.w)) bestPy.set(py, rec)
}

const text = fs.readFileSync(SRC, 'utf8')
let kept = 0
for (const line of text.split('\n')) {
  if (!line || !CJK.test(line)) continue
  const c = line.split('\t')
  if (c.length < 16) continue
  const code = c[7]
  const w = CODE_W[code]
  if (!w) continue
  const pop = Number(c[14]) || 0
  if (w < 3 && pop < MIN_POP) continue
  const lat = Number(c[4])
  const lng = Number(c[5])
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
  const alts = (c[3] ? c[3] + ',' : '') + c[1]
  const zh = alts.split(',').filter(x => x && CJK.test(x) && !/[()]/.test(x))
  const names = [...new Set(zh.map(strip))].filter(Boolean)
  const rec = { lat, lng, pop, w, code, zhAll: names }
  for (const n of zh) {
    put(n, rec)
    const s = strip(n)
    if (s !== n) put(s, rec)
  }
  // 拼音来源不止 asciiname：和政县只写作 Hezheng Xian，别名里还有一堆旧拼写。
  // 去掉行政后缀那一份也收下，好让 id「HezhengTV」对上「hezheng」。
  const latins = new Set([c[1], c[2], ...(c[3] ? c[3].split(',') : [])])
  for (const n of latins) {
    const py = String(n || '').toLowerCase().replace(/[^a-z]/g, '')
    if (!py) continue
    putPy(py, rec)
    const s = py.replace(/(xian|shi|qu|zhou|meng|qi|zhen|xiang|sheng)$/, '')
    if (s.length >= 4 && s !== py) putPy(s, rec)
  }
  kept++
}

const out = {}
for (const [name, r] of best) out[name] = [Math.round(r.lat * 10000) / 10000, Math.round(r.lng * 10000) / 10000, r.pop, r.code]
fs.writeFileSync(OUT, JSON.stringify(out))
// 拼音词条的中文名要挑行政级别最高的那个：酒泉市城区那条记录叫「肃州」，
// 但界面上说这台在「酒泉」，没人会在电视台名字里找自己的区
const zhPick = r => {
  const rank = n => (best.get(n) ? best.get(n).w * 100 + best.get(n).pop / 1e6 : 0)
  return [...(r.zhAll || [])].sort((a, b) => rank(b) - rank(a) || a.length - b.length)[0] || ''
}
const outPy = {}
for (const [py, r] of bestPy) outPy[py] = [Math.round(r.lat * 10000) / 10000, Math.round(r.lng * 10000) / 10000, zhPick(r) || py, r.pop, r.code]
fs.writeFileSync(OUT_PY, JSON.stringify(outPy))
console.log('解析行政/居民点', kept, '行，词条', Object.keys(out).length, '，', (fs.statSync(OUT).size / 1024).toFixed(0) + 'KB')
console.log('拼音词条', Object.keys(outPy).length, '，', (fs.statSync(OUT_PY).size / 1024).toFixed(0) + 'KB')
for (const k of ['北京', '安吉', '义乌', '长沙', '广州', '鹤岗', '巩义', '澧县', '米林']) console.log('  ', k, out[k] || '缺')
for (const k of ['dunhuang', 'jiuquan', 'hebi', 'pingxiang', 'xuzhou', 'hezheng', 'ando', 'yanbian']) console.log('  py', k, outPy[k] || '缺')
