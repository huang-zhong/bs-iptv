import http from 'http'
import fs from 'fs'
import { assertPublicTarget, rewriteManifest, streamProxy, loadAllowedHosts, setAllowedHosts, noteHost, nextHop } from './stream-proxy.mjs'

let fails = 0
const ok = (cond, label) => {
  console.log((cond ? '  PASS ' : '  FAIL ') + label)
  if (!cond) fails++
}

const hosts = new Set()
const data = JSON.parse(fs.readFileSync('public/data/stations.json', 'utf8'))
for (const s of data) for (const st of s.streams || []) {
  try { hosts.add(new URL(st.url).hostname) } catch { /* 非 URL 的脏行，白名单不收就是了 */ }
}
const realHost = [...hosts][0]
loadAllowedHosts()

console.log('== SSRF / 白名单 ==')
const blocked = [
  'http://127.0.0.1/x.m3u8',
  'http://localhost:8080/a',
  'http://192.168.1.10/c',
  'http://172.16.5.5/c172',
  'http://172.31.255.1/c172b',
  'http://10.0.0.5/d',
  'http://169.254.169.254/latest/meta-data/',
  'http://[::1]/e',
  'http://metadata.google.internal/f',
  'http://evil.localhost/g',
  'file:///etc/passwd',
  'ftp://1.2.3.4/h',
  'http://127.0.0.1.nip.io/i',
  `https://www.cloudflare.com/a/index.m3u8`
]
for (const u of blocked) {
  let rejected = false
  let why = ''
  try { await assertPublicTarget(u) } catch (e) { rejected = true; why = e.message }
  ok(rejected, `拒绝 ${u}${rejected ? ' — ' + why : ''}`)
}
let passed = true
try { await assertPublicTarget(`https://${realHost}/live.m3u8`) } catch (e) { passed = false; console.log('    ' + e.message) }
ok(passed, `放行数据内的源站 ${realHost}`)

setAllowedHosts(null)
let openMode = true
try { await assertPublicTarget('https://www.cloudflare.com/a/index.m3u8') } catch { openMode = false }
ok(openMode, '白名单关闭时公网域名仍可代理（供独立部署）')
ok(!(await assertPublicTarget('http://169.254.169.254/').then(() => true, () => false)), '白名单关闭时元数据地址依旧拦截')
loadAllowedHosts()

console.log('\n== 分片主机披露 / 重定向落点 ==')
const ctx0 = { ua: 'UA/1', ref: 'https://ex/' }
const segHost = '203.0.113.9' // TEST-NET-3，公网段但绝不在频道数据里
const segUrl = `http://${segHost}:88/applive/segment_1.ts`
ok(!(await assertPublicTarget(segUrl).then(() => true, () => false)), '未披露的分片主机被拒')
const revealed = new Set()
rewriteManifest(
  ['#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=1', segUrl].join('\n'),
  `https://${realHost}/live/index.m3u8`, '/proxy', ctx0, revealed)
ok(revealed.has(segUrl), '清单重写顺带收集披露地址')
revealed.forEach(noteHost)
ok(!!(await assertPublicTarget(segUrl).then(u => u, () => null)), '披露后分片主机可代理')
noteHost('http://169.254.169.254/latest/meta-data/')
ok(!(await assertPublicTarget('http://169.254.169.254/latest/meta-data/').then(() => true, () => false)),
  '披露也越不过私有地址硬拦')

const hopRes = loc => ({ headers: new Headers(loc === null ? {} : { location: loc }) })
ok(!!(await nextHop(hopRes(`http://${realHost}/b.m3u8`), `https://${realHost}/a.m3u8`).then(u => u, () => null)),
  '同主机重定向放行')
ok((await nextHop(hopRes('/b.m3u8'), `https://${realHost}/live/a.m3u8`)).href === `https://${realHost}/b.m3u8`,
  '相对 Location 正确解析')
ok(!(await nextHop(hopRes('http://169.254.169.254/latest/meta-data/'), `https://${realHost}/a.m3u8`).then(() => true, () => false)),
  '重定向到元数据地址被拒')
ok(!(await nextHop(hopRes('http://10.0.0.9/x.m3u8'), `https://${realHost}/a.m3u8`).then(() => true, () => false)),
  '重定向到内网地址被拒')
const cdnHop = '203.0.113.20' // 源站跳转过去的分发主机，不在频道数据里
const hopped = await nextHop(hopRes(`http://${cdnHop}/disp/x.m3u8`), `https://${realHost}/a.m3u8`)
ok(hopped && hopped.hostname === cdnHop, '重定向落在公网分发主机')
ok(!!(await assertPublicTarget(`http://${cdnHop}/disp/x.m3u8`).then(() => true, () => false)),
  '跳转落点随即被披露放行')
ok((await nextHop(hopRes(null), `https://${realHost}/a.m3u8`)) === null, '无 Location 不算重定向')
setAllowedHosts(new Set([realHost]))
ok(!(await assertPublicTarget(segUrl).then(() => true, () => false)), '换根白名单后旧披露作废')
loadAllowedHosts()

console.log('\n== 清单重写 ==')
const ctx = { ua: 'UA/1', ref: 'https://ex/' }
const master = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=1280000,RESOLUTION=1280x720',
  '720/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=2560000',
  'https://cdn.example.com/hd/1080.m3u8'
].join('\n')
const m = rewriteManifest(master, 'https://cdn.example.com/live/index.m3u8', '/proxy', ctx)
ok(m.includes('u=https%3A%2F%2Fcdn.example.com%2Flive%2F720%2Findex.m3u8'), '相对子清单解析为绝对地址')
ok(m.includes('u=https%3A%2F%2Fcdn.example.com%2Fhd%2F1080.m3u8'), '绝对子清单也走代理')
ok(!m.includes('\n720/index.m3u8'), '原始相对地址已消失')
ok(m.includes('ua=UA%2F1') && m.includes('ref=https%3A%2F%2Fex%2F'), 'UA/Referer 透传到每条线路')

const media = [
  '#EXTM3U',
  '#EXT-X-TARGETDURATION:4',
  '#EXT-X-MAP:URI="init.mp4"',
  '#EXT-X-KEY:METHOD=AES-128,URI="https://k.example.com/key?x=1"',
  '#EXTINF:4.0,',
  'seg-1.ts',
  '#EXT-X-ENDLIST'
].join('\n')
const r = rewriteManifest(media, 'https://cdn.example.com/live/index.m3u8', '/proxy', ctx)
ok(r.includes('#EXT-X-MAP:URI="/proxy?u=https%3A%2F%2Fcdn.example.com%2Flive%2Finit.mp4'), 'EXT-X-MAP 初始化分片被重写')
ok(r.includes('#EXT-X-KEY:METHOD=AES-128,URI="/proxy?u=https%3A%2F%2Fk.example.com%2Fkey%3Fx%3D1'), 'EXT-X-KEY 密钥被重写')
ok(r.includes('u=https%3A%2F%2Fcdn.example.com%2Flive%2Fseg-1.ts'), 'TS 分片被重写')
ok(r.includes('#EXTINF:4.0,'), '#EXTINF 注释行不被当作地址')

const twice = rewriteManifest(r, 'https://cdn.example.com/live/index.m3u8', '/proxy', ctx)
ok(twice === r, '二次重写幂等（不会套娃）')

console.log('\n== 端到端：真实流走一遍 /proxy ==')
const front = http.createServer((req, res) => streamProxy(req, res, () => res.writeHead(404).end()))
await new Promise(r2 => front.listen(0, r2))
const fp = front.address().port

const call = async p => {
  const res = await fetch(`http://127.0.0.1:${fp}${p}`, { signal: AbortSignal.timeout(25000) })
  return { status: res.status, type: res.headers.get('content-type'), body: await res.text() }
}

const bad = await call('/proxy?u=http://127.0.0.1:9/x.m3u8')
ok(bad.status === 502 && /私有|内网|主机/.test(bad.body), `回环上游被拒: ${bad.body.slice(0, 80)}`)

const noTarget = await call('/proxy')
ok(noTarget.status === 400, '缺少 u 参数返回 400')

const scheme = await call('/proxy?u=file:///etc/passwd')
ok(scheme.status === 502, '非法协议返回 502')

const probe = JSON.parse(fs.readFileSync('.tmp-research/streams.json', 'utf8'))
  .filter(s => s.channel && /\.m3u8/i.test(s.url || ''))
const live = await Promise.allSettled(probe.slice(0, 40).map(async s => {
  const q = `/proxy?u=${encodeURIComponent(s.url)}` +
    `&ua=${encodeURIComponent(s.user_agent || '')}&ref=${encodeURIComponent(s.referrer || '')}`
  const res = await call(q)
  return { s, res }
}))
const worked = live.filter(x => x.status === 'fulfilled' && x.value.res.status === 200 && /^#EXTM3U/.test(x.value.res.body))
console.log(`  探测 ${live.length} 条，${worked.length} 条经代理成功取回清单`)
for (const w of worked.slice(0, 3)) {
  const b = w.value.res.body
  console.log('   ', w.value.s.channel, '|', w.value.res.type, '| 分片已重写:', b.includes('/proxy?u='))
}
ok(worked.length > 0, '至少有一条流能通过代理取回可解析的清单')
ok(worked.every(w => !w.value.res.body.includes('u=https%3A%2F%2F127') ), '代理输出不含内网地址')

// 有些源要先跳一两跳 CDN 才出清单，落点靠源站的 Location 现场披露。
// 先独立确认它确有 3xx，再要求代理也取到清单 —— 只看代理结果会漏掉这类链路。
console.log('\n== 源站 3xx 经代理 ==')
let hopTried = 0, hopOk = 0
for (const s of probe.slice(0, 30)) {
  if (hopTried >= 3) break
  // 只测真正在频道数据里的源：其余样本是探测时展开过的 CDN 地址，
  // 白名单本就该拒绝这种直接点名分发主机的请求
  let host = ''
  try { host = new URL(s.url).hostname } catch { continue }
  if (!hosts.has(host)) continue
  let loc = null
  try {
    const up = await fetch(s.url, { redirect: 'manual', signal: AbortSignal.timeout(8000) })
    if (up.status >= 300 && up.status < 400) loc = up.headers.get('location')
    if (up.body) up.body.cancel().catch(() => {})
  } catch { continue }
  if (!loc) continue
  hopTried++
  const q = `/proxy?u=${encodeURIComponent(s.url)}` +
    `&ua=${encodeURIComponent(s.user_agent || '')}&ref=${encodeURIComponent(s.referrer || '')}`
  const res = await call(q)
  const got = res.status === 200 && /^\s*#EXTM3U/.test(res.body)
  if (got) hopOk++
  let where = '?'
  try { where = new URL(loc, s.url).host } catch { /* 跳转地址拼不出来也无妨，日志里留个问号 */ }
  console.log(`    ${s.channel} 3xx -> ${where} | 代理 ${res.status}${got ? ' 取到清单' : ' ' + res.body.slice(0, 70)}`)
}
ok(hopTried === 0 || hopOk === hopTried, `跳转源也能经代理取回清单（${hopOk}/${hopTried}）`)

// 分片主机经常和清单主机不同（A 站出清单、B CDN 出 TS），走一遍真实链路验证披露
const firstBody = worked[0] && worked[0].value.res.body
let segStatus = 0, segBytes = 0, segType = '', segHostSeen = ''
let segPath = firstBody ? firstBody.split(/\r?\n/).find(l => l.startsWith('/proxy?')) : null
for (let k = 0; k < 3 && segPath; k++) {
  const res = await fetch(`http://127.0.0.1:${fp}${segPath}`, { signal: AbortSignal.timeout(30000) })
  const buf = Buffer.from(await res.arrayBuffer())
  segStatus = res.status
  segType = res.headers.get('content-type') || ''
  segBytes = buf.length
  try { segHostSeen = new URL(new URL(segPath, 'http://127.0.0.1').searchParams.get('u')).host } catch { segHostSeen = '?' }
  if (/mpegurl/i.test(segType)) { // 子清单，继续往里钻一层拿真正的分片
    segPath = buf.toString('utf8').split(/\r?\n/).find(l => l.startsWith('/proxy?'))
    continue
  }
  break
}
ok(segStatus === 200 && segBytes > 0 && !/json/i.test(segType),
  `分片可经代理取回（主机披露生效）：${segHostSeen}`, `${segStatus} ${segType} ${segBytes}B`)

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`)
front.close()
process.exit(fails === 0 ? 0 : 1)
