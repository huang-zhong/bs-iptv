// 把 .tmp-research 里的调研数据转成前端直接可用的静态资源。
// 输出 public/data/world.json 与 public/data/stations.json
import fs from 'fs'
import path from 'path'

const SRC = '.tmp-research'
const OUT = 'public/data'
const read = f => fs.readFileSync(path.join(SRC, f), 'utf8')

function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++ } else { quoted = false }
      } else field += c
      continue
    }
    if (c === '"') { quoted = true; continue }
    if (c === ',') { row.push(field); field = ''; continue }
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue }
    if (c === '\r') continue
    field += c
  }
  if (field || row.length) { row.push(field); rows.push(row) }
  const header = rows.shift().map(h => h.trim())
  return rows
    .filter(r => r.length === header.length)
    .map(r => Object.fromEntries(header.map((h, i) => [h, r[i]])))
}

// ---------- 1. 世界地图轮廓 + 国家质心 ----------
const geo = JSON.parse(read('ne110.geojson'))
const nameOf = p => p.name || p.NAME || p.admin || p.ADMIN || ''
const isoOf = p => p.iso_a2 || p.ISO_A2 || p.adm0_a3 || ''

function shrinkRing(ring, tolerance) {
  const out = []
  let last = null
  for (const [lng, lat] of ring) {
    if (last && Math.abs(lng - last[0]) < tolerance && Math.abs(lat - last[1]) < tolerance) continue
    out.push([Math.round(lng * 1000) / 1000, Math.round(lat * 1000) / 1000])
    last = [lng, lat]
  }
  return out.length > 3 ? out : null
}

function ringArea(ring) {
  let s = 0
  for (let i = 0, n = ring.length; i < n; i++) {
    const [x1, y1] = ring[i]
    const [x2, y2] = ring[(i + 1) % n]
    s += x1 * y2 - x2 * y1
  }
  return s / 2
}

const countries = []
for (const f of geo.features) {
  if (!f.geometry) continue
  const ringsIn = f.geometry.type === 'MultiPolygon'
    ? f.geometry.coordinates.map(poly => poly[0])
    : [f.geometry.coordinates[0]]
  const rings = []
  let area = 0
  let cx = 0
  let cy = 0
  for (const ring of ringsIn) {
    const r = shrinkRing(ring, 0.06)
    if (!r) continue
    const a = Math.abs(ringArea(r))
    // 0.05 平方度（约 550 平方公里）以上的岛要留下：马略卡、西西里、济州岛这种
    // 一删，上面的台就全挂在海里，而落点判陆地用的正是这套轮廓
    if (a < 0.05) continue
    rings.push(r)
    area += a
    cx += a * (r.reduce((s, p) => s + p[0], 0) / r.length)
    cy += a * (r.reduce((s, p) => s + p[1], 0) / r.length)
  }
  if (!rings.length) continue
  countries.push({
    name: nameOf(f.properties),
    iso: isoOf(f.properties) || null,
    centroid: [cx / area, cy / area],
    rings
  })
}
countries.sort((a, b) => a.name.localeCompare(b.name))

// ---------- 2. 频道 + 流 ----------
const channels = parseCsv(read('channels.csv'))
const streams = JSON.parse(read('streams.json'))
const logoRows = parseCsv(read('logos.csv'))
const countryRows = parseCsv(read('countries.csv'))

const flagBy = Object.fromEntries(countryRows.map(c => [c.code, c.flag]))
const logoBy = {}
for (const l of logoRows) {
  const key = l.channel
  if (!key || logoBy[key]) continue
  if (l.in_use && l.in_use.toUpperCase() === 'FALSE') continue
  logoBy[key] = l.url
}

// iptv-org 明确拉黑的频道（侵权下架、长期离线），收进来只会让「点了没画面」变多
const blocked = new Set(parseCsv(read('blocklist.csv')).map(r => r.channel))
// tools/probe-quality.mjs 的实测结果；没有就退回按标题里的 1080p 标签排
const measured = fs.existsSync(path.join(SRC, 'quality.json')) ? JSON.parse(read('quality.json')) : null
if (measured) console.log('实测数据', Object.keys(measured).length, '条线路')

// 海外台每个国家最多留几条：按可用线路数从多到少挑，线路多的源活得久
const CAP_OVERSEA = Number(process.env.CAP_OVERSEA || 40)
// 美洲是短板：iptv-org 光美国就有 1674 个带线路的频道，一刀切 40 台等于没收
const CAP_AM = process.env.CAP_AM ? Number(process.env.CAP_AM) : null
const CAP_BY_COUNTRY = {
  US: 400, BR: 260, AR: 200, CL: 190, MX: 180, PE: 180, CO: 150, CA: 150,
  DO: 130, VE: 100, EC: 90, BO: 85, HN: 80, GT: 70, CR: 70, PY: 70,
  SV: 50, PA: 30, NI: 25, UY: 15, HT: 15, JM: 12, CU: 6, GY: 6, SR: 5
}
// 单频道最多带几条线路：备用线路顺延要有得切，3 条太抠
const MAX_LINES = Number(process.env.MAX_LINES || 8)
// 外部清单每个台名先收 24 条候选，最后再让 pickLines 按实测排序砍到 MAX_LINES。
// 之前这里也限 8：卫视的省内网关机排在前面先把坑占满，清单里另外 763 条线路根本进不来
const LIST_CAP = Number(process.env.LIST_CAP || 24)
// 有活源时，仍留在列表里的「测过但连不上」线路最多留几条，纯粹当备胎
const DEAD_KEEP = Number(process.env.DEAD_KEEP || 2)

const streamByChannel = {}
for (const s of streams) {
  if (!s.channel || !s.url) continue
  ;(streamByChannel[s.channel] ||= []).push(s)
}

// cn.m3u 里补充国内源（tvg-id 形如 AnhuiTV.cn@SD）
const m3u = read('cn.m3u').split(/\r?\n/)
for (let i = 0; i < m3u.length; i++) {
  const line = m3u[i].trim()
  if (!line.startsWith('#EXTINF')) continue
  const idm = line.match(/tvg-id="([^"]*)"/)
  const title = line.replace(/^#EXTINF:[^,]*,/, '')
  const url = (m3u[i + 1] || '').trim()
  if (!idm || !idm[1] || !url || url.startsWith('#')) continue
  const id = idm[1].split('@')[0]
  const quality = (title.match(/(\d{3,4})p/) || [])[1] ? title.match(/(\d{3,4})p/)[1] + 'p' : ''
  const list = (streamByChannel[id] ||= [])
  if (!list.some(s => s.url === url)) list.push({ channel: id, url, quality, from: 'cn.m3u' })
}

const QUALITY_RANK = { '2160p': 4, '1080p': 3, '720p': 2, '576p': 1, '480p': 1 }

// 中国：频道落到所属省会/首府，形成 radio.garden 那种城市光点密度
const CN_CITIES = {
  beijing: [39.90, 116.40, '北京'], shanghai: [31.23, 121.47, '上海'],
  tianjin: [39.13, 117.20, '天津'], chongqing: [29.56, 106.55, '重庆'],
  guangzhou: [23.13, 113.26, '广州'], shenzhen: [22.54, 114.06, '深圳'],
  changsha: [28.23, 112.94, '长沙'], hangzhou: [30.27, 120.16, '杭州'],
  nanjing: [32.06, 118.80, '南京'], chengdu: [30.57, 104.07, '成都'],
  wuhan: [30.59, 114.30, '武汉'], xian: [34.34, 108.94, '西安'],
  zhengzhou: [34.75, 113.62, '郑州'], jinan: [36.65, 117.12, '济南'],
  qingdao: [36.07, 120.38, '青岛'], shenyang: [41.80, 123.43, '沈阳'],
  dalian: [38.91, 121.61, '大连'], changchun: [43.82, 125.32, '长春'],
  harbin: [45.80, 126.53, '哈尔滨'], taiyuan: [37.87, 112.55, '太原'],
  hohhot: [40.84, 111.75, '呼和浩特'], urumqi: [43.83, 87.62, '乌鲁木齐'],
  yinchuan: [38.49, 106.23, '银川'], xining: [36.62, 101.78, '西宁'],
  lanzhou: [36.06, 103.83, '兰州'], guiyang: [26.65, 106.63, '贵阳'],
  kunming: [25.04, 102.71, '昆明'], nanning: [22.82, 108.37, '南宁'],
  haikou: [20.02, 110.35, '海口'], fuzhou: [26.07, 119.30, '福州'],
  xiamen: [24.48, 118.09, '厦门'], hefei: [31.82, 117.23, '合肥'],
  nanchang: [28.68, 115.86, '南昌'], shijiazhuang: [38.04, 114.51, '石家庄'],
  lhasa: [29.65, 91.14, '拉萨']
}
const CN_KEYWORDS = [
  [['cctv', 'cgtn', 'centraltv', '中央', 'cetv', 'chc', 'cnfilm', '中央新影', '气象', 'brtv'], CN_CITIES.beijing],
  [['hunan', '芒果', 'mx', '金鹰', 'golden eagle'], CN_CITIES.changsha],
  [['zhejiang', '浙江', 'lcdt'], CN_CITIES.hangzhou],
  [['jiangsu', '江苏', 'lais', '优漫', 'youman'], CN_CITIES.nanjing],
  [['sichuan', '四川', 'cdtv', 'kangba', '凉山', 'liangshan'], CN_CITIES.chengdu],
  [['hubei', '湖北', 'wuhan', '荆门', 'jingmen', '潜江', 'qianjiang', '宜昌', 'yichang'], CN_CITIES.wuhan],
  [['shaanxi', 'shanxi_tv', '陕西', 'xian'], CN_CITIES.xian],
  [['henan', '河南', 'hebi', '鹤壁'], CN_CITIES.zhengzhou],
  [['shandong', '山东'], CN_CITIES.jinan],
  [['qingdao', '青岛', 'qtv'], CN_CITIES.qingdao],
  [['liaoning', '辽宁', 'shenyang'], CN_CITIES.shenyang],
  [['jilin', '吉林', 'changchun', '白城', 'baicheng', '四平', 'siping', '通化', 'tonghua'], CN_CITIES.changchun],
  [['heilongjiang', '黑龙江', 'harbin', '安达', 'ando'], CN_CITIES.harbin],
  [['hebei', '河北', 'shijiazhuang'], CN_CITIES.shijiazhuang],
  [['shanxi', '山西', 'taiyuan'], CN_CITIES.taiyuan],
  [['neimenggu', 'neimonggol', 'innermongolia', '内蒙', '赤峰', 'chifeng'], CN_CITIES.hohhot],
  [['gansu', '兰州', 'anzu', '酒泉', 'jiuquan', '敦煌', 'dunhuang', '和政', 'hezheng'], CN_CITIES.lanzhou],
  [['qinghai', '青海', 'ning'], CN_CITIES.xining],
  [['ningxia', '宁夏', 'yinchuan'], CN_CITIES.yinchuan],
  [['xinjiang', '新疆', 'urumqi', 'bingtuan'], CN_CITIES.urumqi],
  [['xizang', 'tibet', '西藏'], CN_CITIES.lhasa],
  [['yunnan', '云南', 'kunming', '楚雄', 'chuxiong'], CN_CITIES.kunming],
  [['guizhou', '贵州', 'guiyang', '安顺', 'anshun'], CN_CITIES.guiyang],
  [['guangxi', '广西', 'nanning'], CN_CITIES.nanning],
  [['hainan', '海南', '三沙'], CN_CITIES.haikou],
  [['fujian', '福建', 'xiamen', 'strait', '海峡', '东南'], CN_CITIES.fuzhou],
  [['anhui', '安徽', 'hefei', '滁州', 'chuzhou'], CN_CITIES.hefei],
  [['jiangxi', '江西', 'nanchang'], CN_CITIES.nanchang],
  [['dongfang', '东方卫视', 'shanghai', 'smg', 'knews', 'ics'], CN_CITIES.shanghai],
  [['tianjin', '天津'], CN_CITIES.tianjin],
  [['chongqing', '重庆', 'cqtv'], CN_CITIES.chongqing],
  [['guangdong', '广东', 'tvsn', 'nanhai', 'sztv', 'shenzhen', '东莞', 'dongguan', '潮州', 'chaozhou'], CN_CITIES.guangzhou],
  [['beijing', '北京', 'bstv'], CN_CITIES.beijing]
]

// 剩下的地方台靠 cities.csv 反查省份：id 开头的拼音城市名 → CN-XX 区划 → 该区划的锚点城市。
// 查不到就不假装它在省会，丢到中国腹地按哈希散开，至少不把 100 个台堆到北京一个点上。
const citySub = {}
for (const c of parseCsv(read('cities.csv'))) {
  if (c.country !== 'CN' || !c.subdivision) continue
  const k = c.name.toLowerCase().replace(/[^a-z]/g, '')
  if (k && !citySub[k]) citySub[k] = c.subdivision
}
const subdivAnchor = {}
for (const key of Object.keys(CN_CITIES)) {
  const s = citySub[key]
  if (s && !subdivAnchor[s]) subdivAnchor[s] = key
}
const CN_FALLBACK = [34.5, 104.5]
// 列表台名解析出省名时落到省会：湖南卫视在长沙，不在湖南的几何中心
const CN_PROV = {
  北京: 'beijing', 上海: 'shanghai', 天津: 'tianjin', 重庆: 'chongqing',
  河北: 'shijiazhuang', 山西: 'taiyuan', 内蒙古: 'hohhot', 辽宁: 'shenyang',
  吉林: 'changchun', 黑龙江: 'harbin', 江苏: 'nanjing', 浙江: 'hangzhou',
  安徽: 'hefei', 福建: 'fuzhou', 江西: 'nanchang', 山东: 'jinan', 河南: 'zhengzhou',
  湖北: 'wuhan', 湖南: 'changsha', 广东: 'guangzhou', 广西: 'nanning', 海南: 'haikou',
  四川: 'chengdu', 贵州: 'guiyang', 云南: 'kunming', 西藏: 'lhasa', 陕西: 'xian',
  甘肃: 'lanzhou', 青海: 'xining', 宁夏: 'yinchuan', 新疆: 'urumqi'
}

function cnPin(id, names) {
  const hay = (id + ' ' + names.join(' ')).toLowerCase()
  for (const [keys, city] of CN_KEYWORDS) {
    if (keys.some(k => hay.includes(k))) return city
  }
  const m = id.match(/^([A-Z][a-z]{2,})/)
  const sub = m && citySub[m[1].toLowerCase()]
  const anchor = sub && CN_CITIES[subdivAnchor[sub]]
  return anchor || null
}

// ---------- 3. 外部播放列表：地方台的覆盖几乎全靠这些 ----------
// 列表里混着游戏直播间、电影轮播和一堆没来头的地址，只收两种：名字里解析得出地名的，
// 或者央视/卫视那种能靠关键词落点的。落不了点的丢掉——地球上没有它的位置。
const LISTS = '.tmp-research/lists'
const cnGeo = fs.existsSync(path.join(SRC, 'cn-geo.json')) ? JSON.parse(read('cn-geo.json')) : null
// 这三个文件是虎牙/斗鱼/YY 的秀场和游戏直播，一条电视台都没有
const LIST_SKIP = new Set(['aptv-ya.m3u', 'aptv-yu.m3u', 'aptv-bi.m3u'])
// 实测整份 0 命中的合集自动出局：省内移动网关、RFC1918 联通单播、只放本国 IP 的 CDN，
// 在普通宽带上必然全军覆没——一个台都点不亮，却每轮白吃几百次超时（aptv-sdyd 225 条全灭）。
// 只认实测不认合集名字：新源照样先进来跑一轮，跑通了就留着，YIELD_MIN 是判死所需的最小样本
const YIELD_MIN = Number(process.env.YIELD_MIN || 25)
const bannedList = new Set()
if (measured && fs.existsSync(LISTS)) {
  for (const f of fs.readdirSync(LISTS).filter(x => x.endsWith('.m3u') && !LIST_SKIP.has(x))) {
    let tested = 0
    let live = 0
    for (const raw of fs.readFileSync(path.join(LISTS, f), 'utf8').split(/\r?\n/)) {
      const L = raw.trim()
      if (!L || L.startsWith('#')) continue
      const hits = L.match(/https?:\/\/\S+/g)
      if (!hits) continue
      const m = measured[hits[hits.length - 1]]
      if (!m) continue
      tested++
      if (m.live) live++
    }
    if (tested >= YIELD_MIN && !live) bannedList.add(f.replace(/\.m3u$/, ''))
  }
  if (bannedList.size) console.log('整份 0 命中，本合集线路不再收录：' + [...bannedList].join('、'))
}
const JUNK_GROUP = /游戏|电竞|王者荣耀|英雄联盟|原神|和平精英|穿越火线|CS:GO|永劫无间|第五人格|LOL|星际争霸|梦三国|金铲铲|无畏契约|洛克王国|侠客风云传|天天吃鸡|原创IP|舞蹈|舞见|二次元|经典怀旧|派对|星秀|颜值|聊天|电台|交友|唱见|虚拟|趣生活|连麦|一起看|热门游戏|主播|秀场|解说|PK|萌妹|帅哥|美女|逛街|旅游|电视剧|春晚|电影轮播|^VOD\b/
// 繁体地名（新昌新聞綜合、東森財經新聞）要能对上简体的字典
const TRAD = '東廣華寧蘇雲鳳連臺婁綏綿贛遼魯晉閩粵瓊隴滬長齊陽興烏順達澤應麗衛縣區義門開觀電視聞綜資財經網龍鴻慶萬巖峽丹'
const SIMP = '东广华宁苏云凤连台娄绥绵赣辽鲁晋闽粤琼陇沪长齐阳兴乌顺达泽应丽卫县区义门开观电视闻综资财经网龙鸿庆万岩峡丹'
const T2S = Object.fromEntries([...TRAD].map((c, i) => [c, SIMP[i]]))

// 地名匹配：台名里最靠右的市县区名，比「属于某省就扔省会」准得多。
// 外部列表的中文名和 iptv-org 的 alt_names 都走这一条。
const cnGeoPy = fs.existsSync(path.join(SRC, 'cn-geo-py.json')) ? JSON.parse(read('cn-geo-py.json')) : null
// 台名里的「文化」「民生」是栏目词，可 GeoNames 里真有吉林文化镇、河南民生乡——
// 不先剥掉这些词，「西安文化影视」就落到东北去了。
const CAT_WORD = /电视台|电视站|电视|频道|频率|卫视|影视|文化|娱乐|综艺|文艺|综合|新闻|资讯|民生|公共|公益|都市|城市|生活|休闲|消费|财经|经济|金融|法制|法治|社会|科教|科技|科学|教育|校园|少儿|青少|动画|动漫|卡通|儿童|体育|运动|电竞|音乐|歌曲|舞蹈|戏曲|戏剧|旅游|文旅|时尚|健康|医疗|农业|农村|畜牧|纪录|纪实|剧场|电影|故事|院线|购物|商城|数字|互动|融媒|传媒|广电|广播|空中|课堂|学院|精品|优漫|金鹰|蒙语|藏语|维语|彝语|壮语|汉语|方言|地面|备份|备用|主频|高清|超清|标清|蓝光|试看|时移|回看|倍速|广告|直播|全套|完整版/g
// 这些两字名在字典里确实是某个县，但台名里出现时基本都是品牌词
const NOT_PLACE = new Set(['凤凰', '东方', '阳光', '星空', '华娱', '长城', '黄河', '长江', '中原', '华夏', '九州', '天下', '世界', '中国', '中华', '亚洲', '全球', '国际', '明珠', '翡翠', '无线', '新城', '新区', '城区', '开发区'])
const geoByFirst = new Map()
if (cnGeo) {
  for (const k of Object.keys(cnGeo).filter(x => x.length >= 2).sort((a, b) => b.length - a.length)) {
    if (!geoByFirst.has(k[0])) geoByFirst.set(k[0], [])
    geoByFirst.get(k[0]).push(k)
  }
}
// 取最靠右的地名：「衡水枣强综合」要落到枣强，不是衡水
const placeOf = raw => {
  const zh0 = [...String(raw || '')].map(c => T2S[c] || c).join('')
  const zh = zh0.replace(CAT_WORD, ' ')
  let hit = ''
  let at = -1
  for (let i = zh.length - 1; i >= 0 && i > at; i--) {
    const arr = geoByFirst.get(zh[i])
    if (!arr) continue
    for (const k of arr) {
      if (!zh.startsWith(k, i) || NOT_PLACE.has(k)) continue
      // 两字名容易撞进词里（东方卫视的「东方」是海南一个县级市），只认行政地名或大城镇
      if (k.length === 2 && !/^ADM|^PPLA|^PPLC/.test(cnGeo[k][3]) && cnGeo[k][2] < 20000) continue
      at = i
      hit = k
      break
    }
  }
  return hit
}
// 几个常见的繁体地名，字典里 iptv-org 用的是简体，两边都得认
for (const [t, s] of Object.entries({ 鶴: '鹤', 鄭: '郑', 韓: '韩', 溫: '温', 鄧: '邓', 蕭: '萧', 陳: '陈', 馬: '马', 雞: '鸡', 荊: '荆', 薩: '萨', 爾: '尔', 瑪: '玛', 鸞: '鸾', 蘆: '芦', 潯: '浔', 膠: '胶', 餘: '余', 閻: '阎', 隆: '隆' })) T2S[t] = s
// 一串候选名里挑第一个解析得出的地名
const placeOfAny = list => {
  if (!cnGeo) return ''
  for (const n of list) {
    if (!n || !/[\u4e00-\u9fff]/.test(n)) continue
    const hit = placeOf(n)
    if (hit) return hit
  }
  return ''
}
// iptv-org 的 id 开头就是拼音地名：DunhuangTV → dunhuang → 敦煌
const placeOfPy = id => {
  if (!cnGeoPy) return ''
  const m = String(id).match(/^([A-Z][a-z]{2,})/)
  if (!m) return ''
  const py = m[1].toLowerCase()
  const g = cnGeoPy[py]
  if (!g) return ''
  // 只收到 4 个字母以上的拼音，且省名交给拼音表里的区划中心，避免「河北」这种大范围误导
  return py
}

// 列表的 group-title 用的是英文国名，只有这些能直接定国家
const LIST_COUNTRY = new Map([
  ['China', 'CN'], ['United States', 'US'], ['Russia', 'RU'], ['India', 'IN'], ['Italy', 'IT'],
  ['Brazil', 'BR'], ['Iran', 'IR'], ['Spain', 'ES'], ['Turkey', 'TR'], ['Germany', 'DE'],
  ['France', 'FR'], ['United Kingdom', 'GB'], ['Japan', 'JP'], ['Korea Republic', 'KR'],
  ['Canada', 'CA'], ['Australia', 'AU'], ['Mexico', 'MX'], ['Argentina', 'AR'], ['Chile', 'CL'],
  ['Colombia', 'CO'], ['Peru', 'PE'], ['Venezuela', 'VE'], ['Poland', 'PL'], ['Netherlands', 'NL'],
  ['Portugal', 'PT'], ['Sweden', 'SE'], ['Norway', 'NO'], ['Denmark', 'DK'], ['Ukraine', 'UA'],
  ['Egypt', 'EG'], ['Saudi Arabia', 'SA'], ['United Arab Emirates', 'AE'], ['Thailand', 'TH'],
  ['Indonesia', 'ID'], ['Vietnam', 'VN'], ['Malaysia', 'MY'], ['Philippines', 'PH'], ['Singapore', 'SG'],
  ['Pakistan', 'PK'], ['Bangladesh', 'BD'], ['Nigeria', 'NG'], ['South Africa', 'ZA'], ['New Zealand', 'NZ'],
  ['Austria', 'AT'], ['Switzerland', 'CH'], ['Belgium', 'BE'], ['Czech Republic', 'CZ'], ['Romania', 'RO'],
  ['Greece', 'GR'], ['Hungary', 'HU'], ['Bulgaria', 'BG'], ['Finland', 'FI'], ['Ireland', 'IE'],
  ['Israel', 'IL'], ['Hong Kong', 'HK'], ['Taiwan Province of China', 'TW'], ['Macao S.A.R., China', 'MO'],
  ['Kazakhstan', 'KZ'], ['Belarus', 'BY'], ['Uzbekistan', 'UZ'], ['Azerbaijan', 'AZ'], ['Georgia', 'GE'],
  ['Armenia', 'AM'], ['Moldova', 'MD'], ['Serbia', 'RS'], ['Croatia', 'HR'], ['Slovakia', 'SK'],
  ['Slovenia', 'SI'], ['Lithuania', 'LT'], ['Latvia', 'LV'], ['Estonia', 'EE'], ['Iceland', 'IS'],
  ['Luxembourg', 'LU'], ['Malta', 'MT'], ['Cyprus', 'CY'], ['Albania', 'AL'], ['Bosnia', 'BA'],
  ['North Macedonia', 'MK'], ['Morocco', 'MA'], ['Algeria', 'DZ'], ['Tunisia', 'TN'], ['Libya', 'LY'],
  ['Ethiopia', 'ET'], ['Ghana', 'GH'], ['Kenya', 'KE'], ['Uganda', 'UG'], ['Tanzania', 'TZ'],
  ['Cameroon', 'CM'], ['Ivory Coast', 'CI'], ['Angola', 'AO'], ['Mozambique', 'MZ'], ['Zimbabwe', 'ZW'],
  ['Zambia', 'ZM'], ['Namibia', 'NA'], ['Botswana', 'BW'], ['Madagascar', 'MG'], ['Senegal', 'SN'],
  ['Somalia', 'SO'], ['Sudan', 'SD'], ['Iraq', 'IQ'], ['Syria', 'SY'], ['Jordan', 'JO'], ['Lebanon', 'LB'],
  ['Yemen', 'YE'], ['Oman', 'OM'], ['Qatar', 'QA'], ['Kuwait', 'KW'], ['Bahrain', 'BH'],
  ['Afghanistan', 'AF'], ['Nepal', 'NP'], ['Sri Lanka', 'LK'], ['Myanmar', 'MM'], ['Cambodia', 'KH'],
  ['Ecuador', 'EC'], ['Bolivia', 'BO'], ['Uruguay', 'UY'], ['Paraguay', 'PY'], ['Costa Rica', 'CR'],
  ['Panama', 'PA'], ['Dominican Republic', 'DO'], ['Cuba', 'CU'], ['Guatemala', 'GT'], ['Honduras', 'HN'],
  ['El Salvador', 'SV'], ['Nicaragua', 'NI'], ['Puerto Rico', 'PR'], ['Trinidad and Tobago', 'TT'],
  ['Jamaica', 'JM'], ['Venezuela', 'VE']
])
// Free-TV 这类英文合集用短名/组合名，和 iptv-org 的官方写法对不上，补几个别名
for (const [k, v] of [['UK', 'GB'], ['USA', 'US'], ['Korea', 'KR'], ['Mongolia', 'MN'], ['日本 / Japan', 'JP'], ['Czechia', 'CZ']]) LIST_COUNTRY.set(k, v)
const BR_COUNTRY = new Map([['美国', 'US'], ['英国', 'GB'], ['日本', 'JP'], ['韩国', 'KR'], ['印度', 'IN'], ['德国', 'DE'], ['法国', 'FR'], ['意大利', 'IT'], ['泰国', 'TH'], ['俄罗斯', 'RU'], ['加拿大', 'CA'], ['澳大利亚', 'AU'], ['新加坡', 'SG'], ['马来西亚', 'MY'], ['台湾', 'TW'], ['香港', 'HK'], ['澳门', 'MO'], ['西班牙', 'ES'], ['巴西', 'BR'], ['越南', 'VN']])

const normName = s => String(s || '')
  .replace(/[\w-]+="[^"]*"/g, ' ')
  .replace(/[(（[【{][^)）\]】}]*[)）\]】}]/g, ' ')
  .replace(/[\s\u3000·・\-_—~～|｜+＋ⓈⓉⓆⓁⓃⓇ]/g, '')
  .replace(/(\d{3,4})p|fhd|uhd|4k|8k|1080|720|576|480|360|标清|高清|超清|蓝光|倍速|试看|时移|回看|广告|测试|null|unknown|直播/gi, '')
  .replace(/cctv[-_ ]?(\d{1,2})/i, (m, n) => 'cctv' + Number(n))
  .toLowerCase()
  // 台名尾巴上的清晰度标记：浙江卫视HD、厦门卫视标清4M、湖南卫视高清HD3，都得并回本台
  .replace(/(?:uhd|fhd|hd|sd)\d*$/, '')
  .replace(/\d+m$/, '')

const listPlace = new Map() // 站点 id → 解析出的市县区地名
// 列表里的台名后面常挂着 (576p) [Not 24/7] 这种源作者自己标的清晰度，
// 我们实测之后再标，先剥干净；但 (ENG)/(中文) 这种语种标记要留着。
const cleanName = s => String(s || '')
  .replace(/[ⓈⓉⓆⓁⓃⓇ]/g, '') // Free-TV 的「可字幕/可回看」标记，不是台名的一部分
  .replace(/\s*[(（[][^)）\]]{0,12}[)）\]]/g, m => /[\d]{3,4}p|not\s*24|^\[\d|720|1080|576|480|360|4k|hd\b/i.test(m) ? '' : m)
  .replace(/\b\d{1,2}[Mm]\d{3,4}\b/g, '')
  .replace(/(^|[\s\-_·])(uhd|fhd|hd|sd|4k|8k)(?=$|[\s\-_·(（])/gi, ' ')
  .replace(/(高清|超清|标清|蓝光|1080|720)$/g, '')
  .replace(/\s{2,}/g, ' ')
  .trim()
if (cnGeo && fs.existsSync(LISTS)) {
  const found = new Map()
  for (const f of fs.readdirSync(LISTS).filter(x => x.endsWith('.m3u') && !LIST_SKIP.has(x) && !bannedList.has(x.replace(/\.m3u$/, '')))) {
    const lines = fs.readFileSync(path.join(LISTS, f), 'utf8').split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const L = lines[i].trim()
      let name = ''
      let grp = ''
      let url = ''
      if (L.startsWith('#EXTINF')) {
        grp = (L.match(/group-title="([^"]*)"/) || [])[1] || ''
        const c = L.lastIndexOf(',')
        name = c > 0 ? L.slice(c + 1).trim() : L.replace(/^#EXTINF:[^,]*,/, '').trim()
        const nx = (lines[i + 1] || '').trim()
        if (!nx.startsWith('#')) url = nx
      } else if (/^[^#].*,https?:\/\//.test(L)) {
        const k = L.lastIndexOf(',')
        name = L.slice(0, k).trim()
        url = L.slice(k + 1).trim()
      } else continue
      if (!/^https?:\/\//i.test(url) || JUNK_GROUP.test(grp) || JUNK_GROUP.test(name)) continue
      // 直播平台页/短视频站不是电视台流的地址，探针只会拉回一份网页
      if (/\b(?:twitch\.tv|youtube\.com|youtu\.be|facebook\.com|dailymotion\.com|vimeo\.com|tiktok\.com)\b/i.test(url)) continue
      if (/\[[0-9a-f:.]+\]/i.test(url)) continue // IPv6 字面量，本机走不通，白耗探针
      const key = normName(name)
      if (key.length < 2) continue
      let iso = LIST_COUNTRY.get(grp.trim()) || ''
      const br = name.match(/^[(（[]\s*([^\]）)]{2,8})/)
      if (br && BR_COUNTRY.has(br[1].trim())) iso = BR_COUNTRY.get(br[1].trim())
      if (!iso) {
        if (!/[一-鿿]/.test(name)) continue // 拉丁名又没有国家分组，这种交给 iptv-org
        iso = /港澳台|港澳|港·澳·台|港|澳|台/.test(grp)
          ? (/澳/.test(grp + name) ? 'MO' : /台|臺灣/.test(grp + name) ? 'TW' : 'HK')
          : 'CN'
      }
      const id = key + '|' + iso
      let rec = found.get(id)
      const shown = cleanName(name)
      if (!rec) rec = found.set(id, { name: shown, country: iso, urls: new Set(), place: iso === 'CN' ? placeOf(shown) : '' }).get(id)
      if (rec.urls.size < LIST_CAP) rec.urls.add(url)
    }
  }

  // 名字能对上 iptv-org 已有频道的，把线路并过去当备用；对不上的新建频道
  const idx = new Map()
  for (const ch of channels) {
    for (const n of [ch.name, ...(ch.alt_names || '').split(';')]) {
      const k = normName(n) + '|' + ch.country
      if (k.length > 2 && !idx.has(k)) idx.set(k, ch.id)
    }
  }
  const fnv = s => {
    let h = 2166136261
    for (const c of s) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619) }
    return (h >>> 0).toString(36)
  }
  let merged = 0
  let fresh = 0
  let homeless = 0
  for (const [key, rec] of found) {
    const known = idx.get(key)
    if (known) {
      const list = (streamByChannel[known] ||= [])
      for (const u of rec.urls) if (!list.some(s => s.url === u)) list.push({ channel: known, url: u, quality: '', from: 'list' })
      merged++
      continue
    }
    if (rec.country === 'CN' && !rec.place && !cnPin('', [rec.name])) { homeless++; continue }
    const id = 'x' + fnv(key) + '.' + rec.country
    channels.push({ id, name: rec.name, alt_names: '', network: '', owners: '', country: rec.country, categories: '', is_nsfw: 'FALSE', website: '' })
    streamByChannel[id] = [...rec.urls].map(u => ({ channel: id, url: u, quality: '', from: 'list' }))
    if (rec.place) listPlace.set(id, rec.place)
    fresh++
  }
  console.log(`外部列表：唯一频道 ${found.size}，并入已有 ${merged}，新增 ${fresh}，落不了地名丢弃 ${homeless}`)
}

// iptv-org 的 name 常常是英文，国内台要显示中文名，取 alt_names 第一条。
// 下面合并同名频道和最终入表都用这个规则，两边必须一致，否则合并会漏。
// 少数国内台连 alt_names 也是英文（Sichuan Satellite TV），落表就和「四川卫视」并排两根针，
// 这里按拼音把台名换回中文，让它并到同一根针上。
const PINYIN_WS = {
  sichuan: '四川', guangdong: '广东', yanbian: '延边', hunan: '湖南', hubei: '湖北',
  henan: '河南', hebei: '河北', shandong: '山东', shanxi: '山西', shaanxi: '陕西',
  jiangsu: '江苏', zhejiang: '浙江', anhui: '安徽', fujian: '福建', jiangxi: '江西',
  guangxi: '广西', guizhou: '贵州', yunnan: '云南', gansu: '甘肃', qinghai: '青海',
  liaoning: '辽宁', jilin: '吉林', heilongjiang: '黑龙江', xinjiang: '新疆', xizang: '西藏',
  xiamen: '厦门', shenzhen: '深圳', tianjin: '天津', beijing: '北京', chongqing: '重庆',
  hainan: '海南', neimenggu: '内蒙古', innermongolia: '内蒙古'
}
function enWs(s) {
  const m = /^([A-Za-z][A-Za-z' -]*?)\s+satellite tv$/i.exec(String(s || '').trim())
  if (!m) return ''
  const cn = PINYIN_WS[m[1].toLowerCase().replace(/[^a-z]/g, '')]
  return cn ? cn + '卫视' : ''
}
const dispName = ch => {
  const alt = (ch.alt_names || '').split(';').filter(Boolean)
  // 国内台的 iptv-org name 常常是英文（Sichuan Satellite TV），中文名藏在 alt_names 里；
  // 不挑出来它就会和「四川卫视」各立一根针
  if (ch.country !== 'CN') return ch.name
  const cn = alt.find(n => /[一-鿿]/.test(n)) || alt[0] || ''
  return /[一-鿿]/.test(cn) ? cn : (enWs(ch.name) || enWs(cn) || ch.name)
}

// 同一个台在 iptv-org 里常挂着正牌 + HD/高清几条频道，外部列表又按台名新建一条，
// 落到地图上就是安徽卫视三根针，而活源往往只在其中一根上。按「显示名 + 国家」并成一条，
// 线路合起来交给 pickLines 重排；代表名取最短的那个，别让用户看见「安徽卫视高清」。
const PROV_PREFIX = ['新疆', '海南', '陕西', '四川', '青海', '云南', '甘肃', '广东', '黑龙江', '内蒙', '福建']
// 换了名或俗称的台：上海卫视早改名东方卫视，龙江/内蒙是习惯叫法
const WS_ALIAS = { 上海卫视: '东方卫视', 龙江卫视: '黑龙江卫视', 内蒙卫视: '内蒙古卫视' }
const cnNameKeys = new Set(
  channels.filter(c => c.country === 'CN').map(c => normName(cleanName(dispName(c))))
)
// 台名前面多带一层省名的重复条目：新疆兵团卫视就是兵团卫视、海南三沙卫视就是三沙卫视。
// 只在「削掉省名后正好撞上另一个已有台名」时才并，像「西藏卫视藏语」这种同省不同频道的不动它。
function foldKey(ch) {
  let k = normName(cleanName(dispName(ch)))
  if (ch.country !== 'CN') return k + '|' + ch.country
  k = k.replace(/\d+$/, '') // 延边卫视2 → 延边卫视
  k = WS_ALIAS[k] ? normName(WS_ALIAS[k]) : k
  for (const p of PROV_PREFIX) {
    if (!k.startsWith(p) || k.length - p.length < 3) continue
    if (cnNameKeys.has(k.slice(p.length))) { k = k.slice(p.length); break }
  }
  return k + '|' + ch.country
}
{
  const byKey = new Map()
  const keep = []
  let folded = 0
  for (const ch of channels) {
    const k = foldKey(ch)
    const first = byKey.get(k)
    if (!first) {
      byKey.set(k, ch)
      keep.push(ch)
      continue
    }
    const win = cleanName(dispName(ch)).length < cleanName(dispName(first)).length ? ch : first
    const lose = win === ch ? first : ch
    const list = (streamByChannel[win.id] ||= [])
    for (const s of streamByChannel[lose.id] || []) if (!list.some(x => x.url === s.url)) list.push(s)
    streamByChannel[lose.id] = []
    if (win !== first) {
      // 换代表：原先那条要从 keep 里摘掉，否则还是两条
      const at = keep.indexOf(first)
      if (at >= 0) keep[at] = ch
      byKey.set(k, ch)
    }
    if (!listPlace.has(win.id) && listPlace.has(lose.id)) listPlace.set(win.id, listPlace.get(lose.id))
    folded++
  }
  if (folded) {
    channels.length = 0
    channels.push(...keep)
    console.log(`同名频道合并 ${folded} 条（${keep.length} 条留存）`)
  }
}

const stations = []

function classify(ch) {
  if (ch.country !== 'CN') return 'oversea'
  const hay = (ch.id + ' ' + ch.name + ' ' + (ch.alt_names || '')).toLowerCase()
  // CETV/CHC/中央新影/气象 这些也是中央级，原来只认 cctv|cgtn 会把它们踢出中央台
  if (/cctv|cgtn|中央|中国环球电视|cetv|chc|cnfilm|comlan|气象/.test(hay)) return 'cctv'
  if (/卫视|satellite|weishi/.test(hay)) return 'weishi'
  return 'local'
}

// 上游的 quality 标签是从标题文本里抠出来的，实测 397 条自称 1080p 的线路里
// 真解出 1080 的没几条（安徽卫视标 1080p、实测 1280x720）。有实测就一切以实测为准。
// 排序权重：实测能播（含只挂了一轮的）> 没测过 > 连着两轮偶发失败。403/404/非媒体数据这种判死的不留。
// GRACE_H：偶发失败给一轮缓冲——只挂过一次、上次实测还在缓冲期内，就仍按活源占位。
// 没这层缓冲，出口网络抖一小时就能把上千个台打成「本机播不通」，而复测积压要排十几天才轮到
const GRACE_H = Number(process.env.GRACE_H || 48)
const NOW = Date.now()
function lineScore(s) {
  // iptv-org 自己标了 Geo-blocked 的线路（今天全量里 1464 条）在没实测时往后压：
  // 源站只放本国家/本网段，这边点开必然转圈，别占着顺延队列的第一位
  const geo = (s.labels || []).includes('Geo-blocked')
  const m = measured && measured[s.url]
  if (!m) return { dead: false, rank: geo ? 0.5 : 1, height: (QUALITY_RANK[s.quality] || 0) * 200, bitrate: 0, ttfb: 9999, rt: false, head: 0, label: s.quality || '' }
  if (!m.live) {
    if (m.lastLive && (m.strikes || 1) <= 1 && NOW - m.lastLive.at < GRACE_H * 3600e3) {
      return { dead: false, rank: 2, height: m.lastLive.height || 0, bitrate: m.lastLive.bitrate || 0, ttfb: m.ttfb || 9999, rt: !!m.lastLive.rt, head: 0, label: m.lastLive.label || '', flaky: true }
    }
    return { dead: !m.transient, rank: 0, height: 0, bitrate: 0, ttfb: m.ttfb || 9999, rt: false, head: 0, label: '' }
  }
  // 吞吐相对码率的余量：刚好跑满的线看着「能播」，实际一抖就转圈；
  // 余量足的线才轮得到排在前面（只在同为 rt 的线路之间比）
  const head = m.bitrate && m.thr ? Math.min(2, m.thr * 8000 / m.bitrate) : 0
  return { dead: false, rank: 2, height: m.height || 0, bitrate: m.bitrate || 0, ttfb: m.ttfb || 9999, rt: !!m.rt, head, label: m.label || '' }
}

// 只有真正带私网/组播/链路本地地址的线路才配叫「仅运营商内网」。
// 公网域名连不上就是源站没了或被地区限制，不能让用户以为换条宽带就能看。
const PRIVATE_HOST = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|127\.|169\.254\.|22[4-9]\.|2[3-5]\d\.|(f[cd]|fe[89ab]|ff)[0-9a-f]*:|::1)/i
const isPrivateUrl = u => {
  try { return PRIVATE_HOST.test(new URL(u).hostname.replace(/^\[|\]$/g, '')) } catch { return false }
}

// 空心圈得说清为什么点不开，界面才好分工夫：域名撤了的台换网络也救不回来，
// 只在运营商内网通的那种换个宽带就能看。归类只看我们自己的实测 note——
// 上游的 quality/labels 是从标题里抠的，不能当证据。
const WHY = [
  [/ENOTFOUND|getaddrinfo|gethostbyname/i, 'dns'],
  [/反盗链|不是清单|不是媒体数据|(?:清单|分片) [45]\d\d|没有分片/, 'sig'],
  [/./, 'net'] // 剩下全是传输层的锅：socket 被掐、连接超时、TLS 对不上、清单读到一半断
]
const WHY_PRIORITY = ['net', 'dns', 'sig']
const whyOf = note => {
  for (const [re, k] of WHY) if (re.test(note)) return k
  return 'sig'
}

function pickLines(list) {
  const uniq = []
  const urls = new Set()
  for (const s of list) {
    if (!s.url || urls.has(s.url)) continue
    if (!/^https?:\/\//i.test(s.url)) continue // 相对地址出了本仓库就没有意义
    urls.add(s.url)
    uniq.push(s)
  }
  const scored = uniq.map(s => ({ s, v: lineScore(s) }))
  // 实测过的排在没测过的前面：未知线路里死源比例太高，标题标签又不可信
  const alive = scored.filter(x => !x.v.dead)
  // rt 排在画质前面：探针量过本机到源站的吞吐，撑不住码率的 1080p 只会一直转圈，
  // 跑得满的 480p 反倒真看得下去——「播得通」优先于「标得高」
  // 同为 rt 的线路再比余量：231KB/s 撑 1.7Mbps 只是压线，点开就缓冲；余量足的排前面
  const comfy = x => Number(x.v.rt && x.v.head >= 1.35)
  alive.sort((a, b) => (b.v.rank - a.v.rank) || (Number(b.v.rt) - Number(a.v.rt)) || (comfy(b) - comfy(a)) || (b.v.height - a.v.height) || (b.v.bitrate - a.v.bitrate) || (b.v.head - a.v.head) || (a.v.ttfb - b.v.ttfb))
  // 只要有实测能播的线，就别再让「测过但连不上」的省内网关机填满 8 个坑：
  // 播放器是按顺序试线的，前面挂一排死源，用户就只能干等转圈
  let pool = alive
  if (alive.some(x => x.v.rank === 2)) {
    const ok = alive.filter(x => x.v.rank > 0)
    pool = [...ok, ...alive.filter(x => x.v.rank === 0).slice(0, DEAD_KEEP)]
  }
  // 备用线要分散在不同主机上：8 条全堆在同一个 CDN，源站一抖整台就没了。
  // 第一轮每个主机先取一条，剩下的坑位再按分数顺延
  const hostOfLine = u => { try { return new URL(u).hostname } catch { return u } }
  const top = []
  const hosts = new Set()
  for (const x of pool) {
    if (top.length >= MAX_LINES) break
    const h = hostOfLine(x.s.url)
    if (!hosts.has(h)) { hosts.add(h); top.push(x) }
  }
  for (const x of pool) {
    if (top.length >= MAX_LINES) break
    if (!top.includes(x)) top.push(x)
  }
  const proven = top.some(x => x.v.rank === 2)
  // 死因按全部候选线路归类，不是只看打包进去的那几条：判死的多数被砍掉了，
  // 可它们才是「这台为什么点不开」的真正证据
  const votes = {}
  if (!proven) {
    for (const s of uniq) {
      const m = measured && measured[s.url]
      if (!m || m.live) continue
      const k = whyOf(m.note || '')
      votes[k] = (votes[k] || 0) + 1
    }
  }
  const ranked = Object.keys(votes).sort((a, b) => (votes[b] - votes[a]) || (WHY_PRIORITY.indexOf(a) - WHY_PRIORITY.indexOf(b)))
  return {
    // 有一条真解出画面的线路才算「这台播得通」。只靠上游标签撑腰的（rank 1）不算：
    // 实测 397 条自称 1080p 的线路里真解出 1080 的没几条，界面得把没验证过的分开标
    proven,
    // 撑得起 proven 的线路本轮没验通、但还在一次失败缓冲期内——标记留着，界面要说「本轮未复核」
    flaky: proven && top.some(x => x.v.flaky),
    // 展示给用户的线路里有没有真正的私网地址；没有就别把「连不上」说成「只在运营商内网能看」
    intranet: top.some(x => isPrivateUrl(x.s.url)),
    dead: proven ? '' : (ranked[0] || 'unk'),
    streams: top.map(x => ({
      url: x.s.url,
      quality: x.v.label,
      ua: x.s.user_agent || null,
      ref: x.s.referrer || null,
      // rt=true 本机吞吐跑得满这条流的码率，rt=false 是解得出画面但会一直缓冲；
      // 没实测过的（rank 1/0.5）不下结论，字段留空
      ...(x.v.rank === 2 ? { rt: x.v.rt } : {})
    }))
  }
}

// 候选先过一遍硬筛选，再按国家配额挑，最后才分组入表
const usable = []
{
  const seen = new Set()
  for (const ch of channels) {
    if (!ch.id || seen.has(ch.id)) continue
    const list = streamByChannel[ch.id]
    if (!list || !list.length) continue
    if (String(ch.is_nsfw).toUpperCase() === 'TRUE') continue
    if (blocked.has(ch.id)) continue
    seen.add(ch.id)
    usable.push(ch)
  }
}

const byCountry = new Map()
for (const ch of usable) {
  if (!byCountry.has(ch.country)) byCountry.set(ch.country, [])
  byCountry.get(ch.country).push(ch)
}
const chosen = []
const deferred = []
for (const [code, list] of byCountry) {
  if (code === 'CN') { chosen.push(...list); continue } // 国内台是要害，全收
  const lines = ch => new Set((streamByChannel[ch.id] || []).map(s => s.url)).size
  // 同国优先留线路多的：镜像多意味着一条挂了还有下一条
  list.sort((a, b) => lines(b) - lines(a) || a.name.localeCompare(b.name))
  // 配额只该限制「还没验证过」的候选。已经实测出活线的频道直接全收——
  // 上游三万多频道里只有两千出头真有能播的流，再按国家名额砍掉就是在砍真台
  const isLive = ch => (streamByChannel[ch.id] || []).some(s => measured?.[s.url]?.live)
  const live = list.filter(isLive)
  const liveIds = new Set(live.map(ch => ch.id))
  const rest = list.filter(ch => !liveIds.has(ch.id))
  const cap = CAP_BY_COUNTRY[code] || CAP_OVERSEA
  const room = Math.max(0, (CAP_AM ? Math.max(cap, CAP_AM) : cap) - live.length)
  chosen.push(...live, ...rest.slice(0, room))
  // 配额外的频道里还藏着大量「从没测过」的线路，死人堆里也可能有活的，只是没验证过。
  // 按未测线路数排队，每晚放一批进去让探针验，验出活线下一轮就转正
  deferred.push(...rest.slice(room))
}
// 一轮探针只吃得下三千条：先放最有希望的一批（未测线路多的），剩下的攒够结论再放
const untestedOf = id => (streamByChannel[id] || []).reduce((a, s) => a + (measured?.[s.url] ? 0 : 1), 0)
deferred.sort((a, b) => untestedOf(b.id) - untestedOf(a.id))
const EXTRA_PROBE = Number(process.env.EXTRA_PROBE || 2000)
chosen.push(...deferred.slice(0, EXTRA_PROBE))

for (const ch of chosen) {
  const { streams: picks, proven, dead: why, flaky, intranet } = pickLines(streamByChannel[ch.id])
  // 同样「连不上」，海外台是跨境链路到不了源站；国内台得再分一层：
  // 只有展示线路里真有私网/组播地址才叫「仅运营商内网」，公网镜像失效就老实说连不上
  const dead = !why ? '' : why === 'net' ? (ch.country === 'CN' ? (intranet ? 'intranet' : 'net') : 'remote') : why
  if (!picks.length) continue // 实测全挂的频道就别占位了
  stations.push({
    id: ch.id,
    name: dispName(ch),
    en: ch.name,
    group: classify(ch),
    country: ch.country,
    flag: flagBy[ch.country] || '',
    categories: (ch.categories || '').split(';').filter(Boolean),
    logo: logoBy[ch.id] || '',
    streams: picks,
    proven,
    dead,
    // proven 只靠「本轮没验通、但还在一次失败缓冲期内」的线路撑着时才有这个字段，
    // 界面可以据此说明「上次实测 X 小时前」，别把缓冲期说成今天验过
    ...(flaky ? { flaky: true } : {})
  })
}

const byIso = Object.fromEntries(countries.map(c => [c.iso, c]))
const placeCount = {}
// 全球城市字典：没有它，海外台只能按国家质心撒点，俄罗斯、印尼、加拿大的质心本身就在海里
const worldCities = fs.existsSync(path.join(SRC, 'world-cities.json')) ? JSON.parse(read('world-cities.json')) : null
const foldName = s => String(s || '')
  .normalize('NFD')
  .replace(/[̀-ͯ]/g, '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
// 台标里的城市名：三词、两词、单词依次试，撞上几个取人口最大的那个（Springfield 有一百个）
function cityOf(cc, texts) {
  if (!worldCities) return null
  let hit = null
  for (const t of texts) {
    const ws = foldName(t).split(' ').filter(Boolean)
    for (let n = 3; n >= 1; n--) {
      for (let i = 0; i + n <= ws.length; i++) {
        if (n > 1 && ws[i].length < 4) continue
        const g = worldCities.keys[cc + '|' + ws.slice(i, i + n).join(' ')]
        if (g && (!hit || g[3] > hit[3])) hit = g
      }
    }
  }
  return hit ? [hit[0], hit[1], hit[2]] : null
}
// 认不出城市的台，按 id 哈希散到该国的大小城市——真实覆盖就该是这样，
// 而不是全堆在首都或者某个无人的几何中心。只取前 24 座时，美国 340 台挤成 24 个点团，
// 一 zoom out 就是几坨；城市表里每国备了 60 座，放开到 55 座，密度直接降三倍
function countryCity(cc, id) {
  const list = worldCities && worldCities.top && worldCities.top[cc]
  if (!list || !list.length) return null
  let h = 0
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  const c = list[h % Math.min(list.length, 55)]
  return [c[0], c[1], c[2]]
}
// src/lib/globe.js 是同一段判定，但前端模块不是 ESM，构建脚本里自己写一份八行的射线法
function pointInRing(ring, lon, lat) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}
const inLand = (rings, lon, lat) => {
  if (!rings || !rings.length) return true
  for (const rg of rings) if (pointInRing(rg, lon, lat)) return true
  return false
}
// 圣路易斯、累西腓、敖德萨这种港口城市，真实坐标本身就掉在 1:110m 的粗轮廓外面，
// 先把基准点就近拉回陆地。同一个地名只拉一次：不缓存的话每台都从同一个海里点出发，
// 找到的又是同一个岸点，十个海口台就叠成了 20.72,110.35 一个点。
const anchorFix = new Map()
function landAnchor(base, rings, key) {
  if (inLand(rings, base[1], base[0])) return base
  const cached = anchorFix.get(key)
  if (cached) return cached
  for (const rr of [0.02, 0.05, 0.12, 0.3, 0.7]) {
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2
      const la = base[0] + rr * Math.sin(a)
      const lo = base[1] + rr * Math.cos(a)
      if (inLand(rings, lo, la)) {
        const fix = [la, lo]
        anchorFix.set(key, fix)
        return fix
      }
    }
  }
  anchorFix.set(key, base) // 岛港就近找不到陆地，宁可留在真坐标上也不跳一度远
  return base
}
// 同点多台要散开，但散完必须在陆地内：海岸线上的城市一散就进海了
function landScatter(base, rings, key, step, cap) {
  const n = (placeCount[key] = (placeCount[key] || 0) + 1)
  const a0 = landAnchor(base, rings, key)
  const ang = n * 2.399963 // 黄金角
  const rad = Math.min(cap, step * Math.sqrt(n))
  for (let k = 0; k < 5; k++) {
    const rr = rad / (1 << k)
    if (rr < 0.004) break
    const la = a0[0] + rr * Math.sin(ang)
    const lo = a0[1] + rr * Math.cos(ang)
    if (inLand(rings, lo, la)) return [Math.round(la * 1000) / 1000, Math.round(lo * 1000) / 1000]
  }
  // 小岛/半岛上的城市散不出去，就绕着岸点换着角度找落脚点，起点跟着 n 转
  for (const rr of [0.02, 0.05, 0.12, 0.3]) {
    for (let i = 0; i < 24; i++) {
      const a = (((i + n * 5) % 24) / 24) * Math.PI * 2
      const la = a0[0] + rr * Math.sin(a)
      const lo = a0[1] + rr * Math.cos(a)
      if (inLand(rings, lo, la)) return [Math.round(la * 1000) / 1000, Math.round(lo * 1000) / 1000]
    }
  }
  return [Math.round(a0[0] * 1000) / 1000, Math.round(a0[1] * 1000) / 1000]
}
const chById = new Map(channels.map(c => [c.id, c]))
const SHORT_PROV = n => n.replace(/(省|市|自治区|壮族|回族|维吾尔|特别行政区|自治州|地区|盟|林区)/g, '')
const simp = n => [...String(n)].map(c => T2S[c] || c).join('')
// 字典命中 → 落点。省一级的坐标在辖区几何中心（甘肃那条落在祁连山），得换成省会
function geoAt(key) {
  if (!key) return null
  if (cnGeo && cnGeo[key]) {
    const g = cnGeo[key]
    const zh = simp(key)
    return g[3] !== 'ADM1' ? [g[0], g[1], zh] : CN_CITIES[CN_PROV[SHORT_PROV(zh)]] || null
  }
  const p = cnGeoPy && cnGeoPy[key]
  if (!p) return null
  const zh = [...p[2]].map(c => T2S[c] || c).join('')
  return p[4] !== 'ADM1' ? [p[0], p[1], zh] : CN_CITIES[CN_PROV[SHORT_PROV(zh)]] || null
}
for (const s of stations) {
  if (s.country === 'CN') {
    const ch = chById.get(s.id)
    const alt = ch ? (ch.alt_names || '').split(';') : []
    // 中文台名/拼音 id 里解析出的市县区名，比「山东 → 济南」这种省都兜底准得多
    const gp = cnGeo && (listPlace.get(s.id) || placeOfAny([s.name, ...alt]))
    const pin = geoAt(gp) || geoAt(placeOfPy(s.id)) || cnPin(s.id, [s.name, s.en, ...alt])
    const rings = byIso.CN && byIso.CN.rings
    if (pin) {
      const [lat, lng, place] = pin
      const [la, lo] = landScatter([lat, lng], rings, 'CN' + place, 0.13, 0.75)
      s.lat = la
      s.lng = lo
      s.place = place
    } else {
      const [la, lo] = landScatter(CN_FALLBACK, rings, 'CN?', 0.9, 3.4)
      s.lat = la
      s.lng = lo
      s.place = '其他'
    }
  } else {
    const c = byIso[s.country]
    if (!c) { s.skip = true; continue }
    const ch = chById.get(s.id)
    const alt = ch ? (ch.alt_names || '').split(';') : []
    const base = cityOf(s.country, [s.name, s.en, ...alt, ch ? ch.network : '']) ||
      countryCity(s.country, s.id) || [c.centroid[1], c.centroid[0], c.name]
    const [la, lo] = landScatter(base, c.rings, s.country + base[2], 0.07, 0.6)
    s.lat = la
    s.lng = lo
    s.place = base[2] || c.name
  }
}

// 光点分三档，国内外一视同仁：1 国家级综合台，2 省级卫视 / 垂类频道，3 地方台和小众台
// 海外台没有央视卫视这套层级，就拿每国线路最多的两个综合台当大档（chosen 已按线路数降序排过）
const SMALL_CAT = new Set(['religious', 'shop', 'legislative', 'auto', 'public', 'relax', 'weather', 'education'])
const mainSeen = new Map()
for (const s of stations) {
  if (s.country === 'CN') {
    s.tier = s.group === 'cctv' ? 1 : s.group === 'weishi' ? 2 : 3
    continue
  }
  const cats = s.categories
  if (cats.some(c => SMALL_CAT.has(c))) s.tier = 3
  else if (cats.includes('general') && (mainSeen.get(s.country) || 0) < 2) {
    s.tier = 1
    mainSeen.set(s.country, (mainSeen.get(s.country) || 0) + 1)
  } else s.tier = 2
}

const kept = stations.filter(s => !s.skip)
const stats = {
  countries: countries.length,
  stations: kept.length,
  cctv: kept.filter(s => s.group === 'cctv').length,
  weishi: kept.filter(s => s.group === 'weishi').length,
  local: kept.filter(s => s.group === 'local').length,
  oversea: kept.filter(s => s.group === 'oversea').length,
  lines: kept.reduce((a, s) => a + s.streams.length, 0),
  // 界面据此把「本机没验证过能播」的台画成空心圈，见 GlobeCanvas
  proven: kept.filter(s => s.proven).length,
  // 其中靠一次失败缓冲撑住的（本轮没复测通，上次实测还在 GRACE_H 内）
  flaky: kept.filter(s => s.flaky).length,
  // 首选线路实测跑得满码率的台——这条才是「点开就能顺」的数量，proven 只保证解得出画面
  smooth: kept.filter(s => s.streams[0]?.rt === true).length,
  // 在册但还没实测过的线路数：每晚探针就是按这个欠账在还，涨得太快说明源加多了
  probeBacklog: kept.reduce((a, s) => a + s.streams.reduce((b, x) => b + (measured?.[x.url] ? 0 : 1), 0), 0),
  // 空心圈按真实死因分开统计，界面措辞见 src/lib/constants.js 的 DEAD_LABEL
  dead: Object.fromEntries(['intranet', 'net', 'remote', 'sig', 'dns', 'unk'].map(k => [k, kept.filter(s => s.dead === k).length])),
  tiers: [1, 2, 3].map(t => kept.filter(s => s.tier === t).length),
  countriesShown: new Set(kept.filter(s => s.country !== 'CN').map(s => s.country)).size
}

fs.mkdirSync(OUT, { recursive: true })
fs.writeFileSync(path.join(OUT, 'world.json'), JSON.stringify({ countries }))
fs.writeFileSync(path.join(OUT, 'stations.json'), JSON.stringify(kept))
console.log('world.json', (fs.statSync(path.join(OUT, 'world.json')).size / 1024).toFixed(0) + 'KB')
console.log('stations.json', (fs.statSync(path.join(OUT, 'stations.json')).size / 1024).toFixed(0) + 'KB')
console.log(stats)
console.log('CN 示例', kept.filter(s => s.country === 'CN').slice(0, 4).map(s => `${s.name}@${s.place}`).join(' | '))
