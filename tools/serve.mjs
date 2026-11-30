// 生产/预览用：静态托管 dist 并挂上同一套 /proxy，保证打包后 m3u8 依然能播。
import http from 'http'
import fs from 'fs'
import os from 'os'
import path from 'path'
import zlib from 'zlib'
import { streamProxy, loadAllowedHosts } from './stream-proxy.mjs'

const ROOT = path.resolve('dist')
const PORT = Number(process.argv[2] || 5000)
// 默认只绑回环：这台机器自己预览用，同网段看不见。真要对外（局域网共享或服务器上跑）
// 再 HOST=0.0.0.0 node tools/serve.mjs 起，别默认就摊给整个网段
const HOST = process.env.HOST || '127.0.0.1'
loadAllowedHosts(path.resolve('public/data/stations.json'))
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
}

// stations.json 快 3 MB 了，不压的话首屏实打实拉这么多。只压文本类，
// 分片走 /proxy 原样管道，压一层反而破坏流式播放
const GZIPPABLE = new Set(['.html', '.js', '.css', '.json', '.svg'])
const gzCache = new Map()

const gzipOf = (file, raw) => {
  const ext = path.extname(file).toLowerCase()
  if (!GZIPPABLE.has(ext) || raw.length < 1024) return null
  // 按 路径+mtime 缓存：同一份文件只压一次，重新构建后 mtime 变了自动失效
  const mtime = fs.statSync(file).mtimeMs
  const hit = gzCache.get(file)
  if (hit && hit.mtime === mtime) return hit.buf
  const buf = zlib.gzipSync(raw, { level: 9 })
  gzCache.set(file, { mtime, buf })
  // 已经压过的产物（比如带 hash 的 min js）压不动，就别多套一层头
  return buf.length < raw.length ? buf : null
}

const wantsGzip = req => /(^|,)\s*gzip/i.test(req.headers['accept-encoding'] || '')

const serveStatic = (req, res) => {
  const url = new URL(req.url, 'http://local')
  let file = path.join(ROOT, decodeURIComponent(url.pathname))
  if (!file.startsWith(ROOT)) {
    res.writeHead(403).end('forbidden')
    return
  }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(ROOT, 'index.html')
  fs.readFile(file, (e, buf) => {
    if (e) return res.writeHead(404).end('not found')
    // 同一 URL 现在可能回 gzip 也可能回原样，Vary 必须写，不然中间缓存会串内容
    const headers = {
      'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=3600',
      vary: 'Accept-Encoding'
    }
    const gz = wantsGzip(req) ? gzipOf(file, buf) : null
    if (gz) {
      headers['content-encoding'] = 'gzip'
      res.writeHead(200, headers).end(gz)
    } else {
      res.writeHead(200, headers).end(buf)
    }
  })
}

if (!fs.existsSync(path.join(ROOT, 'index.html'))) {
  console.error('dist/index.html 不存在，先执行 npm run build')
  process.exit(1)
}

const server = http.createServer((req, res) => streamProxy(req, res, () => serveStatic(req, res)))
server.on('error', e => {
  // EADDRINUSE 时 Node 不在 exit code 里留信息，不接住就只能看到一个空成功码，很难查
  console.error(e.code === 'EADDRINUSE' ? `端口 ${PORT} 被占着了，先停掉占用进程` : e.message)
  process.exit(1)
})
server.listen(PORT, HOST, () => {
  console.log(`http://127.0.0.1:${PORT}  (dist + /proxy，gzip)`)
  if (HOST !== '127.0.0.1' && HOST !== 'localhost') {
    const ips = Object.values(os.networkInterfaces()).flat()
      .filter(i => i && i.family === 'IPv4' && !i.internal)
      .map(i => i.address)
    console.log(`  对外监听 ${HOST}，局域网可用：${ips.map(ip => `http://${ip}:${PORT}`).join('  ') || '(没取到网卡地址)'}`)
  }
})

// 服务起来就把每天的源同步排上：到点自己拉一轮，不用管计划任务
import('./auto-sync.mjs').then(m => m.startAutoSync())
