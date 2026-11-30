// 同源流代理：浏览器直连这些公开 IPTV 源时，多数会因为缺少 CORS 头被拦；
// 另外一部分源靠 User-Agent / Referer 反盗链。这里把请求转到服务端发出，
// 并把 m3u8 里的分片地址重写回 /proxy，让 hls.js 全程只跟本机同源通信。
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'
import net from 'net'
import fs from 'fs'
import { Buffer } from 'buffer'
import { Agent, fetch as upstreamFetch } from 'undici'

const MAX_MANIFEST = 4 * 1024 * 1024
const MANIFEST_TIMEOUT = 12000
const SEGMENT_TIMEOUT = 20000
const MAX_REDIRECT = 4
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'

// 实测这些镜像新建一条 TLS 要 0.6~1.7s，而 Node 内置 fetch 的连接 4s 空闲就回收：
// 直播清单每隔几秒刷一次，等于每次刷新都重付一遍握手钱。自己接管连接池。
// 用 undici 自己的 fetch 而不是全局 fetch —— 全局那份是 Node 打包进去的 undici，
// 传外部版本的 dispatcher 会符号对不上。
const pool = new Agent({
  keepAliveTimeout: 30000,
  keepAliveMaxTimeout: 10 * 60 * 1000,
  connections: 32,
  headersTimeout: 60000,
  bodyTimeout: 0 // 慢链路大分片由下面每次请求自己的 abort 管，别让内核超时误杀
})

// 分片 URL 带时间/签名，发布出去就不再变；缓存住能整次省掉握手+回源：
// 卡顿重试、切清晰度回看、几秒内重进同一频道都会重复要同一片
const SEG_TTL = 90 * 1000
const SEG_MAX = 8 * 1024 * 1024 // 超过这个体积只转发不缓存，别把内存吃掉
const SEG_BYTES = 64 * 1024 * 1024
const segCache = new Map() // req.url -> { status, headers, chunks, size, at }

// 清单只留 1 秒：够合并 hls.js 的重试和同一轮并发拉取，再久就是自己把直播延迟拉长
const MANIFEST_TTL = 1000
const MANIFEST_BYTES = 32 * 1024 * 1024
const manifestCache = new Map() // req.url -> { status, headers, text, size, at }

function cachePut(store, key, val, cap) {
  if (store.has(key)) store.delete(key)
  store.set(key, val)
  const now = Date.now()
  let total = 0
  for (const [k, v] of store) {
    if (now - v.at > (store === segCache ? SEG_TTL : MANIFEST_TTL)) { store.delete(k); continue }
    total += v.size || 0
  }
  // Map 的迭代顺序就是写入顺序，从头淘汰即近似 LRU
  while (total > cap && store.size) {
    const [k, v] = store.entries().next().value
    total -= v.size || 0
    store.delete(k)
  }
}

const isPrivateIp = ip => {
  const v4 = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (v4) {
    const [a, b] = [+v4[1], +v4[2]]
    if (a === 0 || a === 10 || a === 127 || a === 169) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    if (a === 198 && (b === 18 || b === 19)) return true
    return a >= 224
  }
  const s = ip.toLowerCase().replace(/%/g, '')
  if (s === '::' || s === '::1' || s.startsWith('fe80') || s.startsWith('fc') || s.startsWith('fd')) return true
  if (s.startsWith('::ffff:')) return isPrivateIp(s.slice(7))
  return s.startsWith('2001:db8')
}

// 从已生成的频道数据里提取源站主机，作为代理白名单
let hostsFrom = ''
let hostsMtime = 0
let hostsNext = 0
export function loadAllowedHosts(file = 'public/data/stations.json') {
  hostsFrom = file
  if (!fs.existsSync(file)) {
    console.warn('[proxy] 未找到 ' + file + '，主机白名单关闭；先执行 node tools/build-data.mjs')
    return setAllowedHosts(null)
  }
  const hosts = new Set()
  for (const s of JSON.parse(fs.readFileSync(file, 'utf8'))) {
    for (const st of s.streams || []) {
      try { hosts.add(new URL(st.url).hostname.toLowerCase()) } catch { /* 脏 url 进不了白名单，让它被拒就好 */ }
    }
  }
  setAllowedHosts(hosts)
  console.log(`[proxy] 源站白名单 ${hosts.size} 个主机`)
  return hosts.size
}

// 重切数据后不必重启 dev server：五秒看一次 stations.json 的改动时间，变了就换白名单
export function maybeReloadHosts() {
  const now = Date.now()
  if (now < hostsNext) return
  hostsNext = now + 5000
  if (!hostsFrom) return
  let m = 0
  try { m = fs.statSync(hostsFrom).mtimeMs } catch { return }
  if (m && m !== hostsMtime) { hostsMtime = m; loadAllowedHosts(hostsFrom) }
}

// 主机白名单：只有频道数据里出现过的源站才允许代理，避免本机沦为开放代理。
// 不做 DNS 解析校验 —— 代理/VPN 的 fake-IP 模式会把所有域名解析到 198.18.0.0/15，
// 那种校验会把合法源全部误杀。
let allowHosts = null

// 源站自己披露的主机：清单里的分片主机、重定向落点常常不在频道数据内
// （比如播放清单在 A 站、TS 分片在 B CDN），只放行刚被披露过的那些，
// 并带 TTL，避免白名单单向膨胀。
const DISCLOSE_TTL = 30 * 60 * 1000
const DISCLOSE_MAX = 4096
const disclosed = new Map()

export function setAllowedHosts(hosts) {
  allowHosts = hosts && hosts.size ? new Set([...hosts].map(h => h.toLowerCase())) : null
  disclosed.clear() // 根白名单换了，派生出来的信任也作废
}

const hostOf = u => u.hostname.replace(/^\[|\]$/g, '').toLowerCase()

export function noteHost(raw) {
  if (!allowHosts) return
  let host
  try { host = hostOf(new URL(raw)) } catch { return }
  if (!host || allowHosts.has(host)) return
  if (disclosed.size >= DISCLOSE_MAX && !disclosed.has(host)) {
    const now = Date.now()
    for (const [h, t] of disclosed) { if (now - t > DISCLOSE_TTL) disclosed.delete(h) }
    if (disclosed.size >= DISCLOSE_MAX) disclosed.delete(disclosed.keys().next().value)
  }
  disclosed.set(host, Date.now())
}

// 与白名单无关的硬底线：无论主机受不受信，这些一律拦
function hardCheck(u) {
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只支持 http/https')
  if (u.username || u.password) throw new Error('地址不允许携带凭据')
  const host = hostOf(u)
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) throw new Error('禁止访问内网主机')
  if (net.isIP(host) && isPrivateIp(host)) throw new Error('禁止访问私有地址')
  return host
}

function inTrustChain(host) {
  const seen = disclosed.get(host)
  if (seen) {
    if (Date.now() - seen > DISCLOSE_TTL) disclosed.delete(host)
    else { disclosed.set(host, Date.now()); return true } // 会话还在用，续期
  }
  return allowHosts.has(host)
}

export async function assertPublicTarget(raw) {
  const u = new URL(raw)
  const host = hardCheck(u)
  if (allowHosts && !inTrustChain(host)) throw new Error('该主机不在频道数据内')
  return u
}

// 3xx 的落点：源站肯把用户跳过去，本身就等于对目标主机的披露，
// 所以这里只重新过一遍硬底线 —— 白名单主机一个 302 也不能把本机指向 169.254.169.254
export async function nextHop(res, baseHref) {
  const loc = res.headers.get('location')
  if (!loc) return null
  const u = new URL(loc, baseHref)
  hardCheck(u)
  noteHost(u.href)
  return u
}

const isHlsBody = text => /^\s*(#EXTM3U|#EXT-X-)/.test(text)
const isHlsType = type => /mpegurl|vnd\.apple\.mpegurl|x-m3u/i.test(type || '')

// 把清单里的相对/绝对地址统一换成 /proxy 形式；sink 收集披露出来的绝对地址，
// 用于把分片主机临时加入白名单
export function rewriteManifest(text, baseUrl, selfPath, ctx, sink) {
  const enc = v => encodeURIComponent(v)
  const tail = `&ua=${enc(ctx.ua)}&ref=${enc(ctx.ref)}`
  const to = abs => `${selfPath}?u=${enc(abs)}${tail}`
  const resolve = spec => {
    const abs = new URL(spec, baseUrl).href
    if (sink) sink.add(abs)
    return abs
  }

  const lines = text.split(/\r?\n/)
  const out = lines.map(line => {
    const t = line.trim()
    if (!t) return line
    if (t.startsWith(selfPath + '?')) return line
    if (t.startsWith('#')) {
      return line.replace(/\bURI="([^"]+)"/g, (_, spec) => {
        if (spec.startsWith(selfPath + '?')) return `URI="${spec}"`
        try { return `URI="${to(resolve(spec))}"` } catch { return `URI="${spec}"` }
      })
    }
    if (t.includes('://') && !t.startsWith(selfPath + '?')) {
      try { return to(resolve(t)) } catch { return line }
    }
    if (!t.includes('://')) {
      try { return to(resolve(t)) } catch { return line }
    }
    return line
  })
  return out.join('\n')
}

const send = (res, code, obj) => {
  if (res.headersSent || res.writableEnded) return
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(obj))
}

// 命中缓存就绕过了 assertPublicTarget：条目本身只在当时通过校验时才可能存在，
// 90 秒的 TTL 同时也是「换白名单后旧源最多还能被重放多久」的上限
function lookupCache(key) {
  const m = manifestCache.get(key)
  if (m && Date.now() - m.at < MANIFEST_TTL) return m
  const s = segCache.get(key)
  if (s && Date.now() - s.at < SEG_TTL) {
    segCache.delete(key) // touch：刚被要过就往后放，淘汰时最后轮到它
    segCache.set(key, s)
    return s
  }
  return null
}

function replay(res, hit, headOnly) {
  if (res.headersSent || res.writableEnded) return
  res.writeHead(hit.status, hit.headers)
  if (headOnly) return res.end()
  for (const c of hit.chunks || []) res.write(c)
  if (hit.text != null) return res.end(hit.text)
  res.end()
}

export function streamProxy(req, res, next) {
  maybeReloadHosts()
  const url = new URL(req.url, 'http://local')
  if (url.pathname !== '/proxy') return next()
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method' })

  const target = url.searchParams.get('u')
  if (!target) return send(res, 400, { error: '缺少 u 参数' })

  const ctrl = new AbortController()
  let settled = false
  const finish = (fn, ...a) => { if (settled) return; settled = true; fn(...a) }
  // 客户端一断就掐上游；由此产生的 abort 全部交给下面的 pipeline 兜住，
  // 否则 Readable 的 error 事件没人听就会把整个 dev server 打崩
  req.on('close', () => ctrl.abort())

  const key = req.url
  ;(async () => {
    // 带 Range 的（浏览器分段取 mp4/ts）语义跟整片缓存对不上，一律实时回源
    if (req.method === 'GET' && !req.headers.range) {
      const hit = lookupCache(key)
      if (hit) return finish(replay, res, hit, req.method === 'HEAD')
    }
    let u = await assertPublicTarget(target)
    const ua = url.searchParams.get('ua') || DEFAULT_UA
    const ref = url.searchParams.get('ref') || u.origin + '/'
    const headers = {
      'user-agent': ua,
      referer: ref,
      accept: '*/*',
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8'
    }
    if (req.headers.range) headers.range = req.headers.range

    const isManifestReq = /\.m3u8(\?|$)/i.test(u.pathname + u.search)
    let budget = isManifestReq ? MANIFEST_TIMEOUT : SEGMENT_TIMEOUT
    let timer = setTimeout(() => ctrl.abort(), budget)
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => ctrl.abort(), budget) }
    let up, buf = null
    try {
      // 重定向自己跟：每一跳重新过一遍 SSRF 硬拦，落点由源站当场披露
      for (let hop = 0; hop < MAX_REDIRECT; hop++) {
        arm()
        up = await upstreamFetch(u.href, { headers, redirect: 'manual', signal: ctrl.signal, dispatcher: pool })
        const loc = up.status >= 300 && up.status < 400 ? up.headers.get('location') : null
        if (!loc) break
        const next = await nextHop(up, u.href)
        if (up.body) up.body.cancel().catch(() => {})
        u = next
        budget = MANIFEST_TIMEOUT
      }
      const willRewrite = up.ok && (isHlsType(up.headers.get('content-type') || '') || isManifestReq)
      if (willRewrite) {
        arm() // 清单正文也要读完，超时按清单算
        buf = Buffer.from(await up.arrayBuffer())
      }
    } finally {
      clearTimeout(timer)
    }

    if (!up.ok) {
      return finish(send, res, 502, { error: `上游 ${up.status}`, url: up.url || u.href })
    }

    const ctype = up.headers.get('content-type') || ''
    const finalUrl = up.url || u.href

    if (buf) {
      if (buf.length > MAX_MANIFEST) return finish(send, res, 502, { error: '清单过大' })
      const text = buf.toString('utf8')
      if (isHlsBody(text)) {
        const revealed = new Set()
        const body = rewriteManifest(text, finalUrl, '/proxy', { ua, ref }, revealed)
        revealed.forEach(noteHost)
        const headers = {
          'content-type': 'application/x-mpegURL; charset=utf-8',
          'cache-control': 'no-store',
          'access-control-allow-origin': '*'
        }
        cachePut(manifestCache, key, { status: 200, headers, text: body, size: body.length, at: Date.now() }, MANIFEST_BYTES)
        return finish(() => {
          res.writeHead(200, headers)
          res.end(req.method === 'HEAD' ? undefined : body)
        })
      }
      // 拿到 HTML 通常意味着反盗链没绕过
      if (/text\/html/i.test(ctype) || /^\s*</.test(text)) {
        return finish(send, res, 502, { error: '源返回 HTML，可能被反盗链或需有效 Referer', url: finalUrl })
      }
      return finish(() => {
        res.writeHead(200, { 'content-type': ctype || 'application/octet-stream', 'cache-control': 'no-store' })
        res.end(req.method === 'HEAD' ? undefined : buf)
      })
    }

    const hop = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-encoding', 'content-length', 'date', 'server'])
    const out = {}
    for (const [k, v] of up.headers) if (!hop.has(k)) out[k] = v
    out['cache-control'] = out['cache-control'] || 'no-store'
    out['access-control-allow-origin'] = '*'
    res.writeHead(up.status, out)
    if (req.method === 'HEAD' || !up.body) return finish(() => res.end())
    settled = true
    const body = Readable.fromWeb(up.body)
    let idle = setTimeout(() => ctrl.abort(), SEGMENT_TIMEOUT)
    // 边转发边留一份副本，缓存不额外增加首字节延迟；超体积或中途断掉就丢掉
    // 206 的半截正文不能按整片存，带 Range 的一律不缓存
    let caching = req.method === 'GET' && !req.headers.range
    const chunks = []
    let size = 0
    body.on('data', c => {
      clearTimeout(idle); idle = setTimeout(() => ctrl.abort(), SEGMENT_TIMEOUT)
      if (!caching) return
      if (size + c.length > SEG_MAX) { caching = false; chunks.length = 0; size = 0; return }
      chunks.push(c)
      size += c.length
    })
    try {
      await pipeline(body, res) // 只有走完才算这一片齐了，抛出来的是半截数据
      if (caching && chunks.length) cachePut(segCache, key, { status: up.status, headers: out, chunks, size, at: Date.now() }, SEG_BYTES)
    } catch {
      // 主动断开、上游超时都走这里，属于预期内，静默收尾
    } finally {
      clearTimeout(idle)
      body.destroy()
      if (!res.writableEnded) res.destroy()
    }
    return
  })().catch(e => {
    let msg = e?.name === 'AbortError' ? '上游超时' : String(e.message || e)
    if (e?.cause) msg += '：' + (e.cause.code || e.cause.message || e.cause) // fetch failed 本身不说明为什么连不上
    finish(send, res, 502, { error: msg, url: target })
  })
}
