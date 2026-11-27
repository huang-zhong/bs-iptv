// 抓外部播放列表到 .tmp-research/lists/，供 tools/build-data.mjs 合并。
// 只负责「拿回来 + 记下来」，去重、规范化、落点都在 build-data 里做。
//
//   node tools/fetch-sources.mjs            12 小时内抓过的跳过
//   node tools/fetch-sources.mjs --force    全部重抓
//   node tools/fetch-sources.mjs --only=aptv-ya,guovin-gd
import fs from 'fs'
import os from 'os'
import path from 'path'

const OUT = '.tmp-research/lists'
const MANIFEST = path.join(OUT, 'manifest.json')
const FRESH = 12 * 3600 * 1000
const FORCE = process.argv.includes('--force')
const ONLY = (process.argv.find(a => a.startsWith('--only=')) || '').split('=')[1]

// raw.githubusercontent 抽风就换 jsDelivr 同一个文件
const R = (repo, ref, file) => ({
  raw: `https://raw.githubusercontent.com/${repo}/${ref}/${file}`,
  cdn: `https://cdn.jsdelivr.net/gh/${repo}@${ref}/${encodeURI(file)}`
})

// ---- 跨境 GSLB ----
// 省内运营商网关机（dbiptv.sn.chinamobile.com 那一堆）在境外是彻底连不上的，卫视/央视的
// 海外覆盖全靠这批境外入口：请求先 302 到边缘节点再出清单，签名是即时的，所以只存入口地址。
// 频道码是拼音缩写，逐个实测过：编错的码返回 {"error":"频道 xxx 没有配置任何服务器"}，
// 只有出 #EXTM3U 的才算这台上有。两个入口互为备份。
const GSLB_ENTRY = [
  c => `http://107.150.60.122/live/${c}.m3u8`,
  c => `http://63.141.230.178:82/gslb/zbdq5.m3u8?id=${c}`
]
const GSLB = [
  ['安徽卫视', 'ahwshd'], ['北京卫视', 'bjwshd'], ['重庆卫视', 'cqwshd'], ['东方卫视', 'dfwshd'],
  ['东南卫视', 'dnwshd'], ['甘肃卫视', 'gswshd'], ['广东卫视', 'gdwshd'], ['广西卫视', 'gxwshd'],
  ['贵州卫视', 'gzwshd'], ['河南卫视', 'hawshd'], ['湖北卫视', 'hbwshd'], ['河北卫视', 'hewshd'],
  ['黑龙江卫视', 'hljwshd'], ['湖南卫视', 'hnwshd'], ['吉林卫视', 'jlwshd'], ['江苏卫视', 'jswshd'],
  ['江西卫视', 'jxwshd'], ['辽宁卫视', 'lnwshd'], ['四川卫视', 'scwshd'], ['山东卫视', 'sdwshd'],
  ['陕西卫视', 'snwshd'], ['山西卫视', 'sxwshd'], ['深圳卫视', 'szwshd'], ['天津卫视', 'tjwshd'],
  ['云南卫视', 'ynwshd'], ['浙江卫视', 'zjwshd'], ['内蒙古卫视', 'nmgws'], ['宁夏卫视', 'nxws'],
  ['青海卫视', 'qhws'], ['新疆卫视', 'xjws'], ['西藏卫视', 'xzws'], ['厦门卫视', 'xmws'],
  ['三沙卫视', 'ssws'], ['兵团卫视', 'btws'], ['海南卫视', 'hiws'], ['海峡卫视', 'hxws'],
  ['大湾区卫视', 'nfws'],
  ['CCTV-1', 'cctv1hd'], ['CCTV-2', 'cctv2hd'], ['CCTV-3', 'cctv3hd'], ['CCTV-4', 'cctv4hd'],
  ['CCTV-5', 'cctv5hd'], ['CCTV-5+', 'cctv5p'], ['CCTV-6', 'cctv6hd'], ['CCTV-7', 'cctv7hd'],
  ['CCTV-8', 'cctv8hd'], ['CCTV-9', 'cctv9hd'], ['CCTV-10', 'cctv10hd'], ['CCTV-11', 'cctv11hd'],
  ['CCTV-12', 'cctv12hd'], ['CCTV-13', 'cctv13hd'], ['CCTV-14', 'cctv14hd'], ['CCTV-15', 'cctv15hd'],
  ['CCTV-16', 'cctv16hd'], ['CCTV-17', 'cctv17hd']
]
const genGslb = () => '#EXTM3U\n' + GSLB.flatMap(([n, c]) => GSLB_ENTRY.map(f =>
  `#EXTINF:-1 group-title="${n.startsWith('CCTV') ? '央视' : '卫视'}",${n}\n${f(c)}`)).join('\n') + '\n'

const SOURCES = [
  { slug: 'gslb-ws', note: '跨境 GSLB 卫视/央视镜像（本机境外实测）', gen: genGslb },
  // ---- 国内：地方台覆盖靠这几个大合集 ----
  { slug: 'imdazui-5000', note: '地方台最全的合集（2022 快照）', ...R('imDazui/Tvlist-awesome-m3u-m3u8', 'master', 'm3u/5000个直播源全部有效.m3u') },
  { slug: 'imdazui-3100', note: '同上，另一批', ...R('imDazui/Tvlist-awesome-m3u-m3u8', 'master', 'm3u/3100个全部有效.m3u8') },
  { slug: 'imdazui-local', note: '国内地方台', ...R('imDazui/Tvlist-awesome-m3u-m3u8', 'master', 'm3u/国内地方台.m3u') },
  { slug: 'imdazui-cn', note: '国内电视台', ...R('imDazui/Tvlist-awesome-m3u-m3u8', 'master', 'm3u/国内电视台2022-11.m3u') },
  { slug: 'imdazui-abroad', note: '国外电视台', ...R('imDazui/Tvlist-awesome-m3u-m3u8', 'master', 'm3u/国外电视台2022-11.m3u') },
  { slug: 'aptv-ya', note: 'aptv 大合集一', ...R('Kimentanm/aptv', 'master', 'm3u/ya.m3u') },
  { slug: 'aptv-yu', note: 'aptv 大合集二', ...R('Kimentanm/aptv', 'master', 'm3u/yu.m3u') },
  { slug: 'aptv-bi', note: 'aptv 大合集三', ...R('Kimentanm/aptv', 'master', 'm3u/bi.m3u') },
  { slug: 'aptv-sdyd', note: '山东移动', ...R('Kimentanm/aptv', 'master', 'm3u/sdyd.m3u') },
  { slug: 'aptv-sxyd', note: '陕西移动', ...R('Kimentanm/aptv', 'master', 'm3u/sxyd.m3u') },
  { slug: 'aptv-zjyd', note: '浙江移动', ...R('Kimentanm/aptv', 'master', 'm3u/zjyd.m3u') },
  { slug: 'aptv-ahyd', note: '安徽移动', ...R('Kimentanm/aptv', 'master', 'm3u/ahyd.m3u') },
  { slug: 'aptv-gxyd', note: '广西移动', ...R('Kimentanm/aptv', 'master', 'm3u/gxyd.m3u') },
  // ---- 国内：每天自动扫描可用性，活源比例高 ----
  { slug: 'guovin-gd', note: '每日两次扫描的秒播源', url: 'https://raw.githubusercontent.com/Guovin/iptv-api/gd/output/result.m3u' },
  { slug: 'guovin-gd-ipv4', note: '同上，IPv4 子集', url: 'https://raw.githubusercontent.com/Guovin/iptv-api/gd/output/ipv4/result.m3u' },
  { slug: 'suxuang-ipv4', note: '每日更新 IPv4', ...R('suxuang/myIPTV', 'main', 'ipv4.m3u') },
  { slug: 'suxuang-ipv6', note: '同上，IPv6 子集', v6: true, ...R('suxuang/myIPTV', 'main', 'ipv6.m3u') },
  { slug: 'vbskycn-ipv4', note: '每 6 小时扫描', ...R('vbskycn/iptv', 'master', 'tv/iptv4.m3u') },
  { slug: 'wnhhh-iptv', note: '每日汇总，地方台多', ...R('wnhhh/iptv-list', 'main', 'iptv.m3u') },
  { slug: 'burningc4-ipv4', note: '央视卫视为主', ...R('BurningC4/Chinese-IPTV', 'master', 'TV-IPV4.m3u') },
  { slug: 'yuechan-iptv', note: 'APTV 整理', ...R('YueChan/Live', 'main', 'IPTV.m3u') },
  { slug: 'gao-list', note: '国内大合集（IPv4/IPv6 混合）', ...R('gaotianliuyun/gao', 'master', 'list.m3u') },
  { slug: 'fanmingming-ipv6', note: '精选 IPv6，央视卫视为主', v6: true, ...R('fanmingming/live', 'main', 'tv/m3u/ipv6.m3u') },
  { slug: 'beijing-unicom', note: '北京联通单播源，整份 100% 新线路', ...R('qwerttvv/Beijing-IPTV', 'master', 'IPTV-Unicom.m3u') },
  { slug: 'gitee-cn', note: 'gitee 上的 cn 汇总', url: 'https://gitee.com/boydqz/iptv-source/raw/master/cn.m3u' },
  // 按国家分组的全球公开免费台，意大利/波兰/匈牙利/希腊/俄罗斯量最大；多为官方 HLS 直链
  { slug: 'free-tv', note: 'Free-TV 全球免费台（按国家分组）', url: 'https://raw.githubusercontent.com/Free-TV/IPTV/master/playlist.m3u8' }
]

fs.mkdirSync(OUT, { recursive: true })
const manifest = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) : {}
// 纯 IPv6 源只在有全局 v6 地址的机器上收。没有 v6 时每条连接都要熬完整超时，
// 几百条线路能把一轮探针从 50 分钟拖到 4 小时，在计划任务的 3 小时上限里跑不完
const HAS_V6 = Object.values(os.networkInterfaces()).flat()
  .some(i => i && !i.internal && (i.family === 'IPv6' || i.family === 6) && !/^fe80/i.test(i.address))
const wanted = (ONLY ? SOURCES.filter(s => ONLY.split(',').includes(s.slug)) : SOURCES).filter(s => {
  if (!s.v6 || HAS_V6) return true
  console.log(`跳过 ${s.slug.padEnd(16)} 纯 IPv6 源，本机没有 IPv6 出口`)
  // 之前有 v6 时抓下来的缓存也要清掉，不然 build-data 照样会把它们并进去
  fs.rmSync(path.join(OUT, s.slug + '.m3u'), { force: true })
  delete manifest[s.slug]
  return false
})

async function grab(src) {
  const prev = manifest[src.slug]
  const file = path.join(OUT, src.slug + '.m3u')
  // 本地生成的清单：不联网，每次重算，省得为了它等 12 小时
  if (src.gen) {
    const text = src.gen()
    fs.writeFileSync(file, text)
    const rec = { slug: src.slug, note: src.note, url: '本地生成（境外实测可达）', bytes: text.length, entries: (text.match(/#EXTINF/gi) || []).length, fetchedAt: Date.now(), secs: 0 }
    console.log(`生成 ${src.slug.padEnd(16)} ${(rec.bytes / 1024).toFixed(0).padStart(6)}KB 条目 ${String(rec.entries).padStart(5)}`)
    return rec
  }
  if (!FORCE && prev && prev.bytes > 200 && Date.now() - prev.fetchedAt < FRESH && fs.existsSync(file)) {
    return { ...prev, skipped: true }
  }
  const tries = [src.url, src.raw, src.cdn].filter(Boolean)
  for (const url of tries) {
    const t0 = Date.now()
    try {
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'Mozilla/5.0' } })
      if (!res.ok) continue
      const text = await res.text()
      if (text.length < 200 || !/#EXTINF|^[a-z]+:\/\//im.test(text)) continue
      fs.writeFileSync(file, text)
      const rec = { slug: src.slug, note: src.note, url, bytes: text.length, entries: (text.match(/#EXTINF/gi) || []).length, fetchedAt: Date.now(), secs: Math.round((Date.now() - t0) / 100) / 10 }
      console.log(`抓到 ${src.slug.padEnd(16)} ${(rec.bytes / 1024).toFixed(0).padStart(6)}KB 条目 ${String(rec.entries).padStart(5)}  ${rec.secs}s`)
      return rec
    } catch (e) {
      console.log(`  ${src.slug} 换源：${String(e.name === 'TimeoutError' ? '超时' : e.cause?.code || e.message).slice(0, 40)}`)
    }
  }
  console.log(`失败 ${src.slug}  ${tries.join(' / ')}`)
  return prev && { ...prev, failed: true }
}

// 并发压到 3，githubusercontent 和 jsDelivr 都吃不住几十路并发
const queue = [...wanted]
const results = []
await Promise.all(Array.from({ length: 3 }, async () => {
  for (;;) {
    const src = queue.shift()
    if (!src) return
    const r = await grab(src)
    if (r) results.push(r)
  }
}))

for (const r of results) manifest[r.slug] = r
fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 1))
const tot = Object.values(manifest).filter(m => !m.failed)
console.log(`\n清单 ${tot.length} 个源，条目合计 ${tot.reduce((a, m) => a + (m.entries || 0), 0)}，写入 ${MANIFEST}`)
